// Decides what to show: setup, sign-in or a page of the dashboard.
import { codePage, linkPage, loginPage, mfaPage, newPasswordPage, notConfigured } from "./auth.js";
import { h, icon, logo } from "./dom.js";
import { enter, enterRail, enterSignIn, glider, keysIn, welcome } from "./motion.js";
import { activityPage } from "./page-activity.js";
import { designsPage } from "./page-designs.js";
import { apiPage } from "./page-api.js";
import { overviewPage } from "./page-overview.js";
import { peoplePage } from "./page-people.js";
import { rulesPage } from "./page-rules.js";
import { screensPage } from "./page-screens.js";
import { settingsPage } from "./page-settings.js";
import { teamPage } from "./page-team.js";
import { send } from "./request.js";
import { button, empty, fail, zone } from "./ui.js";

const PAGES = [
  ["overview", "Overview", "grid", "overview", overviewPage], ["screens", "Screens", "door", "screens.read", screensPage], ["designs", "Designs", "palette", "screens.read", designsPage],
  ["people", "People", "user", "people.read", peoplePage], ["rules", "Access rules", "key", "rules.read", rulesPage], ["activity", "Activity", "pulse", "activity.read", activityPage],
  ["team", "Team", "team", "team.read", teamPage], ["api", "API", "code", "settings.write", apiPage], ["settings", "Settings", "gear", "overview", settingsPage],
];
const app = document.getElementById("app");
let state = null, link = null, visit = 0;
let rail = null, here = null; // the marker of the side bar, and the page it is at

// The secret of a link is in the part after #, which is never sent to a
// server. Take it out of the address bar and the history right away.
function takeLink() {
  const found = /^#link=([\w-]{43})$/.exec(location.hash);
  if (!found) return;
  link = found[1];
  history.replaceState(null, "", location.pathname);
}

const show = page => {
  for (const open of document.querySelectorAll("dialog")) open.close();
  app.replaceChildren(page);
  if (page.matches(".auth")) enterSignIn(page);
  app.querySelector("[autofocus]")?.focus();
};

async function begin() {
  if (link) {
    const token = link;
    link = null;
    return show(await linkPage(token));
  }
  try {
    state = await send("/api/admin", "auth.state");
  } catch (error) {
    return show(error.code === "not_configured" ? notConfigured(error.needs) : h("main", { class: "auth" }, h("section", { class: "auth-card" }, empty("Cannot reach the server", error.message, button("Try again", { kind: "primary", onclick: begin })))));
  }
  if (state.stage === "in") return shell();
  show(state.stage === "new_password" ? newPasswordPage() : state.stage === "mfa" ? codePage() : state.stage === "mfa_setup" ? await mfaPage() : loginPage());
}

function shell() {
  zone.name = state.zone;
  const signOut = async () => { try { await send("/api/admin", "auth.logout"); state = null; begin(); } catch (error) { fail(error); } };
  const links = h("div", { class: "rail-links" }, PAGES.filter(([,,, permission]) => state.permissions.includes(permission)).map(([key, label, mark]) => h("a", { href: `#${key}`, "data-page": key, "aria-label": label, "data-tip": label }, icon(mark, 21))));
  const bar = h("nav", { class: "rail", "aria-label": "Main" }, h("a", { class: "rail-logo", href: "#overview", "aria-label": state.org }, logo()), links,
      h("button", { type: "button", "aria-label": "Sign out", "data-tip": "Sign out", onclick: signOut }, icon("out", 21)));
  rail = glider(links);
  here = null;
  show(h("div", { class: "shell" }, bar, h("main", { id: "page", tabindex: -1 })));
  enterRail(bar);
  route();
}

async function route() {
  const holder = document.getElementById("page");
  if (!holder || state?.stage !== "in") return;
  const allowed = PAGES.filter(([,,, permission]) => state.permissions.includes(permission));
  const [key, label,,, page] = allowed.find(([name]) => `#${name}` === location.hash.split("/")[0]) ?? allowed[0];
  const mine = ++visit;
  for (const item of document.querySelectorAll(".rail [data-page]")) {
    if (item.dataset.page === key) { item.setAttribute("aria-current", "page"); rail.to(item); }
    else item.removeAttribute("aria-current");
  }
  document.title = `${label} · ${state.org}`;
  holder.setAttribute("aria-busy", "true");
  const context = { me: state.me, org: state.org, recoveryLeft: state.recoveryLeft, can: permission => state.permissions.includes(permission), refresh: () => mine === visit && route(), current: () => mine === visit, restart: begin, detail: location.hash.split("/")[1] };
  try {
    const content = await page(context);
    if (mine !== visit) return;
    const before = keysIn(holder), fresh = here !== key;
    here = key;
    holder.replaceChildren(...[content].flat());
    if (fresh) enter(holder);
    else welcome(holder, before);
  } catch (error) {
    if (mine !== visit || error.code === "signed_out" || error.code === "mfa_setup") return;
    if (!error.code) console.error(error);
    holder.replaceChildren(empty("This page did not load", error.code ? error.message : "Something went wrong.", button("Try again", { kind: "primary", onclick: route })));
  } finally {
    if (mine === visit) holder.removeAttribute("aria-busy");
  }
}

addEventListener("hashchange", () => {
  takeLink();
  if (link) return begin();
  document.getElementById("page")?.focus({ preventScroll: true });
  scrollTo(0, 0);
  route();
});
addEventListener("session-changed", begin);
// Back at the tab after a while: the session may be over, or the data old.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state?.stage === "in" && !document.querySelector("dialog[open]") && ["", "#overview"].includes(location.hash)) route();
});

takeLink();
begin();
