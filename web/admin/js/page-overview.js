import { api } from "./api.js";
import { heroCloud } from "./auth.js";
import { DEFAULT_DESIGN, cloud } from "./cloud.js";
import { h, icon } from "./dom.js";
import { editPerson } from "./page-people.js";
import { REASONS, addDays, ago, avatar, busy, button, confirmDialog, count, dayName, iconButton, number, segmented, statusTag, tag, toast } from "./ui.js";

const sum = (days, key) => days.reduce((total, day) => total + day[key], 0);
const share = (part, whole) => (whole ? Math.round(100 * part / whole) : 0);

const ALERTS = {
  offline: ({ name }) => [`${name} is offline`, "It has not asked for a code in the last minute", "#screens"],
  unpaired: ({ name }) => [`${name} is not connected`, "Open a connection link on its display", "#screens"],
  closed: ({ name }) => [`Nobody can enter ${name}`, "No access rule covers it", "#rules"],
  ending: ({ name, until }) => [`Access of ${name} ends soon`, `Last day: ${dayName(until)}`, "#people"],
};

function columns(days) {
  const top = Math.max(1, ...days.map(({ ok, no }) => ok + no));
  return h("div", { class: "columns", role: "list", "aria-label": "Scans per day" }, days.map(({ day, ok, no }) =>
    h("div", { class: "column", role: "listitem", tabindex: 0, "aria-label": `${dayName(day)}: ${ok} allowed, ${no} refused`, "data-tip": `${dayName(day)}: ${ok} allowed, ${no} refused` },
      h("i", { class: "no", style: { height: `${100 * no / top}%` } }), h("i", { class: "ok", style: { height: `${100 * ok / top}%` } }),
      h("span", {}, days.length < 10 ? dayName(day, { weekday: "short" }) : [0, 10, 20, 29].includes(days.findIndex(other => other.day === day)) ? dayName(day) : ""))));
}

function statistics(days, totals) {
  const body = h("div", {});
  const paint = length => {
    const now = days.slice(-length), before = days.slice(-2 * length, -length), ok = sum(now, "ok"), no = sum(now, "no"), past = sum(before, "ok");
    const change = past ? Math.round(100 * (ok - past) / past) : null;
    body.replaceChildren(h("div", { class: "figures" }, h("strong", {}, number(ok)), h("strong", { class: "second" }, number(no)), h("span", {}, h("i", { class: "key ok" }), "allowed ", h("i", { class: "key no" }), "refused", change !== null && h("small", {}, `${change >= 0 ? "+" : ""}${change}% entries vs. the ${length} days before`))),
      columns(now),
      h("div", { class: "pair" }, h("a", { href: "#screens", class: "sub" }, h("strong", {}, `${totals.online} / ${totals.activeScreens}`), "screens online"), h("a", { href: "#rules", class: "sub" }, h("strong", {}, number(totals.rules)), "access rules on")));
  };
  paint(7);
  return h("section", { class: "card stats" }, h("header", {}, h("h2", {}, "Statistics"), segmented("Period", [[7, "Weekly"], [30, "Monthly"]], 7, paint)), body);
}

function today(day, doors) {
  const total = day.ok, rest = total - doors.reduce((all, { count: n }) => all + n, 0);
  const parts = [...doors, ...(rest > 0 ? [{ name: "Other", count: rest }] : [])];
  return h("section", { class: "card today" }, h("header", {}, h("h2", { class: "small" }, "Entries today"), h("a", { class: "round", href: "#activity", "aria-label": "Open the activity log" }, icon("arrow"))),
    h("strong", { class: "huge" }, number(total)),
    total ? [h("div", { class: "split", "aria-hidden": "true" }, parts.map(({ count: n }, i) => h("i", { class: `p${i}`, style: { "flex-grow": n } }))),
      h("ul", { class: "legend" }, parts.map(({ name, count: n }, i) => h("li", {}, h("i", { class: `key p${i}` }), h("span", {}, name), h("b", {}, `${share(n, total)}%`))))] : h("p", { class: "hint" }, "Entries appear here after the first scan of the day."));
}

function busiest(hours) {
  const parts = [["Morning", 5, 12], ["Midday", 12, 17], ["Evening", 17, 29]].map(([name, from, to]) => {
    let n = 0;
    for (let hour = from; hour < to; hour++) n += hours[hour % 24];
    return { name, n };
  });
  const total = parts.reduce((all, { n }) => all + n, 0), top = Math.max(...parts.map(({ n }) => n));
  return h("section", { class: "card busiest" }, h("h2", { class: "small" }, "Busiest time"), total ? h("div", { class: "bars" }, parts.map(({ name, n }) =>
    h("div", { "data-tip": `${name}: ${count(n, "entry", "entries")} in 7 days`, tabindex: 0, class: n === top ? "top" : "" }, h("b", {}, `${share(n, total)}%`), h("i", { style: { height: `${72 * n / top}%` } }), h("span", {}, name)))) : h("p", { class: "hint" }, "No entries in the last 7 days."));
}

function attention(alerts, total, screens) {
  let at = 0;
  const holder = h("section", { class: "attention", "aria-label": "Needs attention" });
  const paint = () => {
    if (!alerts.length) return holder.replaceChildren(h("div", { class: "pill" }, h("span", { class: "dot" }, icon("check", 18)), screens ? h("div", {}, h("strong", {}, "All clear"), h("small", {}, "Every screen is online and in use")) : h("a", { href: "#screens" }, h("strong", {}, "Add your first screen"), h("small", {}, "Then add people and a rule that lets them in"))));
    const [title, text, href] = ALERTS[alerts[at].kind](alerts[at]);
    holder.replaceChildren(h("div", { class: "pill" }, h("span", { class: "dot" }, icon("warn", 18)), h("a", { href }, h("strong", {}, title), h("small", {}, text)),
      alerts.length > 1 && iconButton("right", `Next of ${total}`, () => { at = (at + 1) % alerts.length; paint(); holder.querySelector("button").focus(); })), alerts.length > 1 && h("p", {}, `${at + 1} of ${total} to look at`));
  };
  paint();
  return holder;
}

function safety({ lockdown }, { can, me, refresh }) {
  const change = async on => { await api("lockdown", { on }); toast(on ? "Every door is closed" : "Doors work again"); refresh(); };
  if (lockdown) return h("section", { class: "card safety alarm" }, h("div", { class: "safety-art" }, icon("lock", 44)), h("div", {}, h("h2", {}, "Lockdown is on"), h("p", {}, "No code opens any door until it is lifted."), can("lockdown") && button("Lift lockdown", { mark: "unlock", kind: "light", onclick: busy(() => change(false)) })));
  if (!me.mfa) return h("section", { class: "card safety" }, h("div", { class: "safety-art" }, icon("shield", 44)), h("div", {}, h("h2", {}, "Protect your account"), h("p", {}, "Add a second step to your sign-in."), h("a", { class: "button lavender", href: "#settings" }, icon("shield", 18), "Turn it on")));
  return h("section", { class: "card safety" }, h("div", { class: "safety-art" }, icon("shield", 44)), h("div", {}, h("h2", {}, "Lockdown is off"), h("p", {}, "In an emergency, close every door at once."),
    can("lockdown") && button("Lockdown", { mark: "lock", kind: "lavender", onclick: () => confirmDialog("Close every door?", "Nobody will be able to enter with a code, including staff. Make sure there is another way in and out.", "Start lockdown", () => change(true)) })));
}

function calendar(last, onpick) {
  let end = last, chosen = null;
  const holder = h("section", { class: "calendar", "aria-label": "Pick a day" });
  const paint = () => {
    const days = Array.from({ length: 6 }, (_, i) => addDays(end, i - 5));
    holder.replaceChildren(h("header", {}, h("h2", { class: "big" }, dayName(end, { month: "long", year: "numeric" })), h("div", {}, iconButton("left", "Earlier days", () => { end = addDays(end, -6); paint(); }), iconButton("right", "Later days", () => { end = addDays(end, 6); paint(); }, { disabled: end >= last }))),
      h("div", { class: "days" }, days.map(day => h("button", { type: "button", "aria-pressed": String(day === (chosen ?? last)), "aria-label": dayName(day, { dateStyle: "full" }), onclick: () => { chosen = day; paint(); onpick(day); } }, h("span", {}, dayName(day, { weekday: "short" })), h("b", {}, String(Number(day.slice(8))))))));
  };
  paint();
  return holder;
}

const entryCard = entry => h("article", { class: "entry" }, avatar(entry.person || "?", 38), h("div", {}, h("strong", {}, entry.person || "Unknown"), h("p", {}, entry.ok ? `Entered ${entry.screen}` : `${REASONS[entry.reason] ?? entry.reason}${entry.screen ? ` · ${entry.screen}` : ""}`), h("small", {}, ago(entry.at))), statusTag(entry));

function recent(first) {
  let result = "all", day = "";
  const list = h("div", { class: "entries" }), all = h("a", { href: "#activity", class: "round", "aria-label": "Open the activity log" }, icon("arrow"));
  let asked = 0;
  const paint = items => list.replaceChildren(...(items.length ? items.slice(0, 5).map(entryCard) : [h("p", { class: "hint" }, "Nothing here.")]));
  const load = async () => {
    const mine = ++asked;
    const { items } = await api("activity.list", { result, from: day, until: day });
    if (mine === asked) paint(items);
  };
  const tabs = h("div", { class: "tabs" });
  const paintTabs = () => tabs.replaceChildren(...[["all", "All"], ["ok", "Allowed"], ["no", "Refused"]].map(([key, label]) => h("button", { type: "button", "aria-pressed": String(result === key), onclick: async () => { result = key; paintTabs(); await busyLoad(); } }, label)));
  const busyLoad = async () => { try { await load(); } catch (error) { toast(error.message, "bad"); } };
  paintTabs();
  paint(first);
  return { node: h("section", {}, h("header", {}, h("h2", {}, "Activity"), all), tabs, list), pick: next => { day = next; busyLoad(); } };
}

export async function overviewPage(ctx) {
  const data = await api("overview");
  const { people, screens, designs, totals } = data;
  const designOf = screen => designs.find(({ id }) => id === screen.designId) ?? DEFAULT_DESIGN;
  const activity = recent(data.recent);
  const add = () => editPerson(null, ctx);
  return h("div", { class: "overview" },
    h("div", { class: "left" },
      h("section", { class: "hero" }, h("div", {}, h("h1", {}, `Every door in ${ctx.org}, in one place`), h("p", {}, "Add people, decide where and when they can enter, and see every scan as it happens."), ctx.can("people.write") && button("Add person", { mark: "plus", kind: "primary", onclick: add })), heroCloud(360)),
      h("section", { class: "card members" }, h("header", {}, h("h2", {}, "People"), h("a", { href: "#people", class: "hint" }, number(totals.people)), ctx.can("people.write") && iconButton("plus", "Add person", add)),
        people.length ? h("div", { class: "faces", tabindex: 0, "aria-label": "Newest people" }, people.map(({ id, name }) => h("a", { href: `#people/${id}` }, avatar(name, 64), h("span", {}, name)))) : h("p", { class: "hint" }, "No people yet.")),
      today(data.days.at(-1), data.doors), busiest(data.hours), statistics(data.days, totals),
      h("div", { class: "stack" }, attention(data.alerts, data.alertCount, totals.screens), safety(data, ctx))),
    h("aside", { class: "side" }, calendar(data.today, activity.pick),
      h("section", {}, h("header", {}, h("h2", {}, "Screens"), h("a", { href: "#screens", class: "round", "aria-label": "Open screens" }, icon("arrow"))),
        screens.length ? h("div", { class: "doors", tabindex: 0, "aria-label": "Screens" }, screens.map(screen => h("a", { href: `#screens/${screen.id}`, class: "door-card" }, h("div", { class: "face", style: { background: designOf(screen).colors.background } }, cloud(designOf(screen), { size: 200, hover: true }).node), h("strong", {}, screen.name), h("small", {}, screen.site), screenTag(screen)))) : h("p", { class: "hint" }, "No screens yet.")),
      activity.node));
}

export const screenTag = ({ status, paired, online }) => (status !== "active" ? tag("Off") : !paired ? tag("Not connected", "warn") : online ? tag("Online", "good") : tag("Offline", "bad"));
