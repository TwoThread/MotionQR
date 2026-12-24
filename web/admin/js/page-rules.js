import { api } from "./api.js";
import { h, icon } from "./dom.js";
import { rise } from "./motion.js";
import { weekMap } from "./week.js";
import { REASONS, busy, button, confirmDialog, count, dialog, empty, field, form, input, pageHead, picker, segmented, select, tag, toast, toggle, zone } from "./ui.js";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export function whenText({ days, from, to }) {
  const when = days.length === 7 ? "Every day" : days.length > 2 && days.at(-1) - days[0] === days.length - 1 ? `${DAYS[days[0]]} to ${DAYS[days.at(-1)]}` : days.map(day => DAYS[day]).join(", ");
  return `${when}, ${from === "00:00" && to === "24:00" ? "all day" : `${from} to ${to}${from > to ? " the next day" : ""}`}`;
}
const names = (list, ids) => ids.map(id => list.find(item => item.id === id)?.name).filter(Boolean);
const listText = items => (items.length > 3 ? `${items.slice(0, 3).join(", ")} and ${items.length - 3} more` : items.join(", "));

function editRule(rule, data, ctx) {
  const { groups, people, screens } = data, sites = [...new Set(screens.map(({ site }) => site))].sort();
  const who = { all: rule?.who.all ?? false }, where = { all: rule?.where.all ?? false };
  const pickGroups = picker("who", "Groups", groups.map(({ id, name }) => [id, name]), rule?.who.groups ?? [], "No groups yet."), pickPeople = picker("people", "Single people", people.map(({ id, name }) => [id, name]), rule?.who.people ?? [], "No people yet.");
  const pickSites = picker("where", "Whole sites", sites.map(name => [name, name]), rule?.where.sites ?? [], "No screens yet."), pickScreens = picker("screens", "Single screens", screens.map(({ id, name, site }) => [id, `${name}, ${site}`]), rule?.where.screens ?? [], "No screens yet.");
  const pickDays = picker("days", "Days", DAYS.map((name, i) => [i, name]), rule?.days ?? [0, 1, 2, 3, 4, 5, 6]);
  const some = (state, ...nodes) => { const holder = h("div", {}, nodes); holder.hidden = state.all; return holder; };
  const whoSome = some(who, pickGroups.node, pickPeople.node), whereSome = some(where, pickSites.node, pickScreens.node);
  const week = weekMap("The hours this rule opens"), draw = () => week.show({ days: pickDays.value(), from: from.value, to: to.value });
  const clock = value => input({ value, maxlength: 5, inputmode: "numeric", placeholder: "08:00", class: "clock", oninput: () => draw() });
  const from = clock(rule?.from ?? "00:00"), to = clock(rule?.to ?? "24:00");
  pickDays.node.addEventListener("click", draw);
  draw();
  const box = dialog(rule ? rule.name : "New access rule", form([
    field("name", "Name", input({ value: rule?.name ?? "", maxlength: 80, autofocus: !rule, placeholder: "Members, opening hours" })),
    h("fieldset", {}, h("legend", {}, "Who"), segmented("Who", [[false, "Chosen people"], [true, "Everyone"]], who.all, value => { who.all = value; whoSome.hidden = value; }), whoSome),
    h("fieldset", {}, h("legend", {}, "Where"), segmented("Where", [[false, "Chosen screens"], [true, "Every screen"]], where.all, value => { where.all = value; whereSome.hidden = value; }), whereSome),
    h("fieldset", {}, h("legend", {}, "When"), pickDays.node, h("div", { class: "two" }, field("from", "From", from), field("to", "To", to, "An earlier hour than the start means the next day.")), week.node),
    toggle("enabled", "Rule is on", rule?.enabled ?? true),
  ], "Save rule", async values => {
    const pad = value => (/^\d:/.test(value) ? `0${value}` : value);
    await api("rules.save", { ...(rule && { id: rule.id, rev: rule.rev }), name: values.name, enabled: values.enabled === "on", from: pad(values.from), to: pad(values.to), days: pickDays.value(),
      who: { all: who.all, groups: pickGroups.value(), people: pickPeople.value() }, where: { all: where.all, sites: pickSites.value(), screens: pickScreens.value() } });
    box.close();
    toast("Rule saved. It applies from now.");
    ctx.refresh();
  }, rule && button("Delete", { kind: "quiet-danger", onclick: () => confirmDialog(`Delete ${rule.name}?`, "People who entered only through this rule can no longer enter.", "Delete", async () => { await api("rules.delete", { id: rule.id }); box.close(); ctx.refresh(); }) })), { wide: true });
}

function editGroup(group, ctx) {
  const box = dialog(group ? group.name : "New group", form([field("name", "Name", input({ value: group?.name ?? "", maxlength: 40, autofocus: true }))], "Save", async values => {
    await api("groups.save", { ...values, ...(group && { id: group.id, rev: group.rev }) });
    box.close();
    ctx.refresh();
  }, group && button("Delete", { kind: "quiet-danger", onclick: () => confirmDialog(`Delete ${group.name}?`, "Its people stay, but lose the access they had through this group.", "Delete", async () => { await api("groups.delete", { id: group.id }); box.close(); ctx.refresh(); }) })));
}

/** "Would she get in?" answered by the same decision the door makes. */
function checker({ people, screens }) {
  const result = h("div", { role: "status" });
  const now = new Intl.DateTimeFormat("sv-SE", { timeZone: zone.name, dateStyle: "short", timeStyle: "short" }).format(); // 2026-01-31 08:00
  return h("section", { class: "card checker" }, h("h2", {}, "Check access"), h("p", { class: "hint" }, "Would this person get in? This asks the same question the door does."), form([
    field("personId", "Person", select(people.map(({ id, name }) => [id, name]))), field("screenId", "Screen", select(screens.map(({ id, name, site }) => [id, `${name}, ${site}`]))),
    h("div", { class: "two" }, field("day", "Day", input({ type: "date", value: now.slice(0, 10) })), field("time", "Time", input({ value: now.slice(11, 16), maxlength: 5, class: "clock" }))),
  ], "Check", async values => {
    const { ok, reason, rule, rules } = await api("rules.check", values);
    result.replaceChildren(h("div", { class: `verdict ${ok ? "good" : "bad"}` }, icon(ok ? "check" : "close", 18), h("p", {}, h("b", {}, ok ? `Yes, by “${rule}”. ` : `No. ${REASONS[reason]}. `), !ok && rules.length ? `Rules that cover them here: ${rules.map(item => `${item.name} (${item.enabled ? whenText(item) : "off"})`).join("; ")}` : "")));
    rise(result.firstChild);
  }), result);
}

export async function rulesPage(ctx) {
  const data = await api("rules.list");
  const { rules, groups, people, screens } = data, write = ctx.can("rules.write");
  const add = () => write && button("New rule", { mark: "plus", kind: "primary", onclick: () => editRule(null, data, ctx) });
  const flip = rule => busy(async () => { const { id, rev, name, who, where, days, from, to } = rule; await api("rules.save", { id, rev, name, who, where, days, from, to, enabled: !rule.enabled }); ctx.refresh(); });
  if (write && ctx.detail === "new") {
    history.replaceState(null, "", "#rules");
    setTimeout(() => ctx.current() && editRule(null, data, ctx));
  }
  return [pageHead("Access rules", "Every door is closed to everyone unless a rule here opens it.", add()),
    h("div", { class: "rules-layout" }, h("div", { class: "rule-list" }, rules.length ? rules.map(rule => h("article", { "data-key": rule.id, class: `card rule ${rule.enabled ? "" : "off"}` },
      h("header", {}, h("h2", {}, rule.name), rule.enabled ? tag("On", "good") : tag("Off")),
      h("dl", {}, h("div", {}, h("dt", {}, icon("user", 16), "Who"), h("dd", {}, rule.who.all ? "Everyone" : listText([...names(groups, rule.who.groups), ...names(people, rule.who.people)]) || "Nobody left")),
        h("div", {}, h("dt", {}, icon("door", 16), "Where"), h("dd", {}, rule.where.all ? "Every screen" : listText([...rule.where.sites.map(site => `All of ${site}`), ...names(screens, rule.where.screens)]) || "No screens left")), h("div", {}, h("dt", {}, icon("clock", 16), "When"), h("dd", {}, whenText(rule)))), weekMap(`Open: ${whenText(rule)}`).show(rule).node,
      write && h("div", { class: "actions" }, button("Edit", { onclick: () => editRule(rule, data, ctx) }), button(rule.enabled ? "Turn off" : "Turn on", { kind: "text", onclick: flip(rule) })))) : h("div", { class: "card" }, empty("No rules yet", "Start with one group, the doors it may open and the hours.", add(), "key"))),
    h("div", {}, h("section", { class: "card" }, h("header", {}, h("h2", {}, "Groups"), write && button("New group", { mark: "plus", onclick: () => editGroup(null, ctx) })), groups.length ? h("ul", { class: "group-list" }, groups.map(group => h("li", {}, h("span", {}, group.name, h("small", {}, count(people.filter(person => person.groups.includes(group.id)).length, "person", "people"))), write && button("Edit", { kind: "text", "aria-label": `Edit ${group.name}`, onclick: () => editGroup(group, ctx) })))) : h("p", { class: "hint" }, "Groups let one rule cover many people.")),
      people.length && screens.length ? checker(data) : null))];
}
