import { api } from "./api.js";
import { h } from "./dom.js";
import { linkDialog } from "./page-screens.js";
import { ago, avatar, button, busy, confirmDialog, count, dayName, dialog, empty, field, form, input, pageHead, picker, saveCsv, select, table, tag, toast } from "./ui.js";

const personTag = ({ status, until }, today = new Date().toISOString().slice(0, 10)) => (status !== "active" ? tag("Suspended", "bad") : until && until < today ? tag("Ended", "warn") : tag("Active", "good"));

export async function editPerson(person, ctx, known) {
  const groups = known ?? (await api("people.list")).groups;
  const chosen = picker("groups", "Groups", groups.map(({ id, name }) => [id, name]), person?.groups ?? [], "No groups yet. Add them under Access rules.");
  const pass = busy(async () => {
    const { token, seconds } = await api("people.invite", { id: person.id });
    linkDialog("Pass for the phone", `${person.name} opens this link on their phone. The pass is tied to that phone${person.device ? " and replaces the one they have now" : ""}.`, `${location.origin}/pass#${token}`, seconds);
  });
  const box = dialog(person ? person.name : "Add person", [
    person && h("div", { class: "strip" }, personTag(person), h("span", {}, person.device ? `Phone connected ${ago(person.device.at)}` : "No phone connected"), button(person.device ? "Replace phone" : "Create phone pass", { mark: "phone", onclick: pass }),
      person.device && button("Remove phone", { onclick: () => confirmDialog("Remove the phone?", `${person.name} cannot enter until you create a new pass.`, "Remove", async () => { await api("people.revoke", { id: person.id }); box.close(); ctx.refresh(); }) })),
    form([
      field("name", "Full name", input({ value: person?.name ?? "", maxlength: 80, autofocus: !person })),
      h("div", { class: "two" }, field("email", "Email (optional)", input({ type: "email", value: person?.email ?? "", maxlength: 160 })), field("phone", "Phone (optional)", input({ type: "tel", value: person?.phone ?? "", maxlength: 24 }))),
      chosen.node,
      h("div", { class: "two" }, field("from", "First day (optional)", input({ type: "date", value: person?.from ?? "" })), field("until", "Last day (optional)", input({ type: "date", value: person?.until ?? "" }))),
      h("div", { class: "two" }, field("status", "Status", select([["active", "Active"], ["suspended", "Suspended, cannot enter"]], person?.status ?? "active")), field("ref", "Member number (optional)", input({ value: person?.ref ?? "", maxlength: 64 }), "Their ID in another system. The API finds people by it.")),
    ], person ? "Save" : "Add person", async values => {
      const saved = await api("people.save", { ...values, groups: chosen.value(), ...(person && { id: person.id, rev: person.rev }) });
      box.close();
      toast(person ? "Saved" : `${saved.name} was added`);
      ctx.refresh();
      if (!person) editPerson(saved, ctx, groups);
    }, person && button("Delete", { kind: "quiet-danger", onclick: () => confirmDialog(`Delete ${person.name}?`, "Their pass stops working at once. Past entries stay in the activity log.", "Delete", async () => { await api("people.delete", { id: person.id }); box.close(); ctx.refresh(); }) })),
  ], { wide: true });
}

/** Rows of a CSV file, with quotes and either separator. */
export function parseCsv(text) {
  const clean = text.replace(/^\ufeff/, ""), comma = (clean.split("\n", 1)[0].match(/;/g) ?? []).length > (clean.split("\n", 1)[0].match(/,/g) ?? []).length ? ";" : ",";
  const rows = [[""]];
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const char = clean[i], row = rows.at(-1);
    if (quoted) {
      if (char === '"' && clean[i + 1] === '"') { row[row.length - 1] += '"'; i++; }
      else if (char === '"') quoted = false;
      else row[row.length - 1] += char;
    } else if (char === '"') quoted = true;
    else if (char === comma) row.push("");
    else if (char === "\n") rows.push([""]);
    else if (char !== "\r") row[row.length - 1] += char;
  }
  return rows.filter(row => row.some(cell => cell.trim()));
}

const FIELDS = ["name", "email", "phone", "ref", "groups", "from", "until"];
function importPeople(ctx) {
  const file = h("input", { type: "file", accept: ".csv,text/csv" });
  const box = dialog("Import people", [h("p", {}, "Choose a CSV file with these columns. Only the name is required. Separate several groups with | and write dates as 2026-01-31."),
    button("Download an empty file", { mark: "download", onclick: () => saveCsv("people.csv", [FIELDS]) }),
    form([field("file", "CSV file", file)], "Import", async () => {
      if (!file.files[0]) throw Object.assign(new Error("Choose a file first."), { code: "invalid", field: "file" });
      const [head = [], ...rows] = parseCsv(await file.files[0].text());
      const names = head.map(name => name.trim().toLowerCase());
      if (!names.includes("name") || !rows.length) throw Object.assign(new Error("The first row must hold the column names, with people below it."), { code: "invalid", field: "file" });
      if (rows.length > 500) throw Object.assign(new Error("Import up to 500 people at a time."), { code: "invalid", field: "file" });
      try {
        const { count: added } = await api("people.import", { rows: rows.map(row => Object.fromEntries(FIELDS.map(name => [name, (row[names.indexOf(name)] ?? "").trim()]))) });
        box.close();
        toast(`${count(added, "person", "people")} added`);
        ctx.refresh();
      } catch (error) {
        if (!error.row) throw error;
        throw Object.assign(new Error(`Row ${error.row + 1}, ${error.field}: ${error.message} Nothing was imported.`), { code: "invalid", field: "file" });
      }
    })]);
}

export async function peoplePage(ctx) {
  const { people, groups } = await api("people.list");
  const write = ctx.can("people.write"), open = write ? person => editPerson(person, ctx, groups) : null;
  if (open && ctx.detail) {
    const wanted = people.find(({ id }) => id === ctx.detail);
    history.replaceState(null, "", "#people");
    if (wanted || ctx.detail === "new") setTimeout(() => ctx.current() && open(wanted ?? null));
  }
  const holder = h("div", { class: "card" });
  let words = "", group = "", status = "";
  const paint = () => {
    const found = people.filter(person => (!group || person.groups.includes(group)) && (!status || (status === "nophone" ? !person.device : person.status === status)) && `${person.name} ${person.email} ${person.phone} ${person.ref}`.toLowerCase().includes(words));
    holder.replaceChildren(found.length ? table("People", [["Name", ({ name, email }) => h("span", { class: "who" }, avatar(name, 36), h("span", {}, name, email && h("small", {}, email)))], ["Groups", person => person.groups.map(id => tag(groups.find(other => other.id === id)?.name ?? ""))], ["Phone pass", ({ device }) => (device ? "Connected" : "None")], ["Until", ({ until }) => (until ? dayName(until, { dateStyle: "medium" }) : "No end")], ["Status", person => personTag(person)]], found, open) : empty("Nobody found", "Try another search.", null, "search"));
  };
  paint();
  const add = () => button("Add person", { mark: "plus", kind: "primary", onclick: () => open(null) });
  return [pageHead("People", `${count(people.length, "person", "people")} who may get access.`, write && [button("Import", { mark: "upload", onclick: () => importPeople(ctx) }), add()]),
    people.length ? [h("div", { class: "filters" }, h("input", { type: "search", placeholder: "Search by name, email or number", "aria-label": "Search people", oninput: event => { words = event.target.value.toLowerCase(); paint(); } }),
      select([["", "All groups"], ...groups.map(({ id, name }) => [id, name])], "", { "aria-label": "Group", onchange: event => { group = event.target.value; paint(); } }), select([["", "Any status"], ["active", "Active"], ["suspended", "Suspended"], ["nophone", "No phone pass"]], "", { "aria-label": "Status", onchange: event => { status = event.target.value; paint(); } })), holder]
      : h("div", { class: "card" }, empty("Add the first person", "People enter with a pass on their phone. Adding someone does not open any door until an access rule does.", write && add(), "user"))].flat();
}
