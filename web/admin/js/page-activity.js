import { api } from "./api.js";
import { h } from "./dom.js";
import { cascade, enter } from "./motion.js";
import { REASONS, avatar, busy, button, dateTime, empty, input, pageHead, saveCsv, segmented, statusTag, table, toast } from "./ui.js";

const AUDIT = {
  "setup": "Set up the dashboard", "login": "Signed in", "login.new": "Signed in from a new browser", "login.flood": "Many failed sign-ins in an hour", "activity.export": "Exported the entry log", "login.failed": "Failed sign-in", "mfa.failed": "Wrong verification code", "confirm.failed": "Wrong password when confirming", "password.changed": "Changed their password", "password.reset": "Reset their password",
  "mfa.enabled": "Turned on two-step verification", "mfa.disabled": "Turned off two-step verification", "passkey.added": "Added the passkey", "passkey.removed": "Removed the passkey", "passkey.failed": "A passkey was refused", "passkey.copied": "Refused a passkey that looks copied", "signed_out_everywhere": "Signed out everywhere", "invite.accepted": "Joined the team",
  "screens.save": "Saved screen", "screens.pair": "Made a connection link for", "screens.paired": "Display connected", "screens.unpair": "Disconnected the display of", "screens.delete": "Deleted screen", "designs.save": "Saved design", "designs.delete": "Deleted design",
  "people.save": "Saved person", "people.import": "Imported people", "people.invite": "Made a phone pass for", "people.enrolled": "Phone connected", "people.revoke": "Removed the phone of", "people.delete": "Deleted person", "groups.save": "Saved group", "groups.delete": "Deleted group",
  "rules.save": "Saved rule", "rules.delete": "Deleted rule", "team.invite": "Invited", "team.uninvite": "Cancelled the invitation of", "team.save": "Changed the role or status of", "team.reset": "Made a reset link for", "team.delete": "Removed from the team",
  "keys.create": "Created API key", "keys.delete": "Deleted API key", "settings.save": "Changed settings", "lockdown.on": "Started a lockdown", "lockdown.off": "Lifted the lockdown",
};

/** A list that grows with "Load more". */
function growing(caption, columns, load, none) {
  const holder = h("div", { class: "card" });
  let items = [], asked = 0;
  const more = async (reset, before) => {
    const mine = ++asked, page = await load(before);
    if (mine !== asked) return;
    const seen = reset ? 0 : items.length;
    items = reset ? page.items : [...items, ...page.items];
    const rows = table(caption, columns, items, null, Infinity);
    holder.replaceChildren(items.length ? rows : page.next ? h("p", { class: "hint" }, "Nothing in the newest entries.") : empty(...none), page.next ? h("div", { class: "actions centre" }, button("Load more", { onclick: busy(() => more(false, page.next)) })) : "");
    if (holder.isConnected) cascade([...holder.querySelectorAll("tbody tr")].slice(seen), 0, 25);
  };
  return { holder, reload: () => more(true) };
}

function entries() {
  const filter = { result: "all", search: "", from: "", until: "" };
  const list = growing("Entries", [["Person", ({ person }) => h("span", { class: "who" }, avatar(person || "?", 32), person || "Unknown")], ["Screen", ({ screen, site }) => (screen ? `${screen}, ${site}` : "None")], ["Result", entry => statusTag(entry)], ["Why", ({ reason }) => REASONS[reason] ?? reason], ["Time", ({ at }) => dateTime(at)]],
    before => api("activity.list", { ...filter, before }), ["No entries", "Scans appear here within a second."]);
  const apply = () => list.reload().catch(error => toast(error.message, "bad"));
  let timer;
  const date = (key, label) => h("label", {}, label, input({ type: "date", onchange: event => { filter[key] = event.target.value; apply(); } }));
  const save = button("Export CSV", { mark: "download", onclick: busy(async () => {
    const { items } = await api("activity.list", { ...filter, export: true });
    saveCsv("entries.csv", [["Time", "Person", "Screen", "Site", "Result", "Reason"], ...items.map(entry => [new Date(entry.at).toISOString(), entry.person, entry.screen, entry.site, entry.ok ? "Allowed" : "Refused", REASONS[entry.reason] ?? entry.reason])]);
  }) });
  return { list, node: [h("div", { class: "filters" }, h("input", { type: "search", placeholder: "Search person or screen", "aria-label": "Search entries", oninput: event => { filter.search = event.target.value; clearTimeout(timer); timer = setTimeout(apply, 300); } }), segmented("Result", [["all", "All"], ["ok", "Allowed"], ["no", "Refused"]], "all", value => { filter.result = value; apply(); }), date("from", "From"), date("until", "To"), save), list.holder] };
}

export async function activityPage(ctx) {
  const holder = h("div", { class: "stacked" });
  const show = async which => {
    if (which === "entries") {
      const { list, node } = entries();
      await list.reload();
      holder.replaceChildren(...node);
    } else {
      const list = growing("Audit log", [["Who", ({ name }) => name || "System"], ["What", ({ op, target }) => `${AUDIT[op] ?? op}${target ? ` ${target}` : ""}`], ["Details", ({ detail }) => (detail === "new" ? "New" : detail)], ["Address", ({ ip }) => ip], ["Time", ({ at }) => dateTime(at)]], before => api("audit.list", { before }), ["Nothing yet", "Changes appear here."]);
      await list.reload();
      holder.replaceChildren(list.holder);
    }
  };
  await show("entries");
  const change = async which => { await show(which); enter(holder); };
  return [pageHead("Activity", "Every scan, and every change made in the dashboard. Neither can be edited.", ctx.can("audit.read") && segmented("Log", [["entries", "Entries"], ["audit", "Audit log"]], "entries", value => change(value).catch(error => toast(error.message, "bad")))), holder];
}
