import { api } from "./api.js";
import { DEFAULT_DESIGN, cloud } from "./cloud.js";
import { h } from "./dom.js";
import { qrImage } from "./auth.js";
import { screenTag } from "./page-overview.js";
import { ago, button, busy, codeTime, confirmDialog, count, dialog, empty, field, form, input, pageHead, secretBox, select, table, toast } from "./ui.js";

/** A one-time link, to open on another device. */
export function linkDialog(title, text, url, seconds) {
  dialog(title, [h("p", {}, text), qrImage(url, "QR code of the link"), secretBox(url), h("p", { class: "hint" }, `Works once, for ${seconds >= 7200 ? `${seconds / 3600} hours` : `${seconds / 60} minutes`}. Anyone who has it can use it, so send it only to the right person.`)]);
}

function editScreen(screen, { designs, sites, codeSeconds }, ctx) {
  const preview = cloud(designs.find(({ id }) => id === screen?.designId) ?? DEFAULT_DESIGN, { size: 220 });
  const choose = select([["", "Default (blue cloud)"], ...designs.map(({ id, name }) => [id, name])], screen?.designId ?? "", { onchange: event => preview.show(designs.find(({ id }) => id === event.target.value) ?? DEFAULT_DESIGN) });
  const siteList = h("datalist", { id: "sites" }, sites.map(site => h("option", { value: site })));
  const pair = busy(async () => {
    const { token, seconds } = await api("screens.pair", { id: screen.id });
    linkDialog("Connect a display", `Open this link in the browser of the display at ${screen.name}. It replaces the display connected now, if there is one.`, `${location.origin}/door#${token}`, seconds);
  });
  const box = dialog(screen ? screen.name : "New screen", [
    screen && h("div", { class: "strip" }, screenTag(screen), h("span", {}, screen.seen ? `Last seen: ${ago(screen.seen)}` : "Has not shown a code yet"), button(screen.paired ? "Connect another display" : "Connect display", { mark: "link", onclick: pair }),
      screen.paired && button("Disconnect", { onclick: () => confirmDialog("Disconnect the display?", "It stops showing codes at once. Connect it again with a new link.", "Disconnect", async () => { await api("screens.unpair", { id: screen.id }); box.close(); ctx.refresh(); }) })),
    h("div", { class: "with-preview" }, form([
      field("name", "Name", input({ value: screen?.name ?? "", maxlength: 80, placeholder: "Main entrance", autofocus: !screen })), field("site", "Site", input({ value: screen?.site ?? "", maxlength: 60, list: "sites", placeholder: "Downtown" }), "Access rules can cover a whole site."), siteList,
      field("designId", "Design", choose), field("status", "Status", select([["active", "On"], ["disabled", "Off, shows no codes"]], screen?.status ?? "active")), codeTime(screen?.codeSeconds, codeSeconds), field("note", "Note", input({ value: screen?.note ?? "", maxlength: 200 })),
    ], screen ? "Save" : "Add screen", async values => {
      const saved = await api("screens.save", { ...values, codeSeconds: values.codeSeconds ? Number(values.codeSeconds) : null, ...(screen && { id: screen.id, rev: screen.rev }) });
      box.close();
      toast("Screen saved");
      ctx.refresh();
      if (!screen) editScreen(saved, { designs, sites, codeSeconds }, ctx);
    }, screen && button("Delete", { kind: "quiet-danger", onclick: () => confirmDialog(`Delete ${screen.name}?`, "Its display stops working and it is taken out of the access rules. The activity log stays.", "Delete", async () => { await api("screens.delete", { id: screen.id }); box.close(); ctx.refresh(); }) })), preview.node),
  ], { wide: true });
}

export async function screensPage(ctx) {
  const { screens, designs, codeSeconds } = await api("screens.list");
  const sites = [...new Set(screens.map(({ site }) => site))].sort();
  const open = ctx.can("screens.write") ? screen => editScreen(screen, { designs, sites, codeSeconds }, ctx) : null;
  const add = open && button("Add screen", { mark: "plus", kind: "primary", onclick: () => open(null) });
  if (open && ctx.detail) {
    const wanted = screens.find(({ id }) => id === ctx.detail);
    history.replaceState(null, "", "#screens");
    if (wanted || ctx.detail === "new") setTimeout(() => ctx.current() && open(wanted ?? null));
  }
  const holder = h("div", { class: "card" });
  // Each screen beside its own code, which moves under the pointer.
  const face = id => {
    const design = designs.find(other => other.id === id) ?? DEFAULT_DESIGN, node = h("span", { class: "thumb" }, cloud(design, { size: 120, hover: true }).node);
    node.style.background = design.colors.background;
    return node;
  };
  let words = "", site = "";
  const paint = () => {
    const found = screens.filter(screen => (!site || screen.site === site) && `${screen.name} ${screen.site} ${screen.note}`.toLowerCase().includes(words));
    holder.replaceChildren(found.length ? table("Screens", [["Name", ({ name, designId }) => h("span", { class: "who" }, face(designId), name)], ["Site", screen => screen.site], ["Design", ({ designId }) => designs.find(({ id }) => id === designId)?.name ?? "Default"], ["New code", screen => `Every ${screen.codeSeconds ?? codeSeconds} s`], ["Status", screenTag], ["Last seen", ({ seen }) => (seen ? ago(seen) : "Never")]], found, open) : empty("No screens found", "Try another search.", null, "search"));
  };
  paint();
  return [pageHead("Screens", `${count(screens.length, "screen")} at ${count(sites.length, "site")}. Each one shows a fresh code that works once.`, add),
    screens.length ? [h("div", { class: "filters" }, h("input", { type: "search", placeholder: "Search screens", "aria-label": "Search screens", oninput: event => { words = event.target.value.toLowerCase(); paint(); } }), select([["", "All sites"], ...sites.map(name => [name, name])], "", { "aria-label": "Site", onchange: event => { site = event.target.value; paint(); } })), holder]
      : h("div", { class: "card" }, empty("Add your first screen", "A screen is any display by a door: a tablet, a monitor, an old phone.", open && button("Add screen", { mark: "plus", kind: "primary", onclick: () => open(null) }), "door"))].flat();
}
