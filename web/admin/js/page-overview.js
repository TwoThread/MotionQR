import { api } from "./api.js";
import { DEFAULT_DESIGN, cloud } from "./cloud.js";
import { busiestHour, dayRing, hours } from "./day.js";
import { h, icon, svg } from "./dom.js";
import { mark } from "./dots.js";
import { cascade, countTo, glider, grow, leave, move, pop, rise } from "./motion.js";
import { editPerson } from "./page-people.js";
import { REASONS, addDays, ago, avatar, busy, button, confirmDialog, count, dayName, iconButton, number, segmented, statusTag, tag, toast } from "./ui.js";

const sum = (days, key) => days.reduce((total, day) => total + day[key], 0);

const ALERTS = {
  storage: () => ["The store is almost full", "Doors stop when it is. Shorten the entry log, or give it more memory", "#settings"],
  backup: () => ["The nightly backup did not run", "The last one is more than a day and a half old", "#overview"],
  backup_copy: () => ["The backup did not leave the server", "The copy kept elsewhere is more than a day and a half old", "#overview"],
  offline: ({ name }) => [`${name} is offline`, "It has not asked for a code in the last minute", "#screens"],
  unpaired: ({ name }) => [`${name} is not connected`, "Open a connection link on its display", "#screens"],
  closed: ({ name }) => [`Nobody can enter ${name}`, "No access rule covers it", "#rules"],
  ending: ({ name, until }) => [`Access of ${name} ends soon`, `Last day: ${dayName(until)}`, "#people"],
};

const ROWS = 11;
/** A column of dots for each day. Filled dots are allowed, rings refused. */
function columns(days) {
  const wide = days.length < 10 ? 4 : 1, top = Math.max(1, ...days.map(({ ok, no }) => ok + no)), each = Math.ceil(top / (ROWS * wide));
  const rows = Math.max(3, Math.ceil(Math.max(...days.map(({ ok, no }) => Math.round(ok / each) + Math.min(no, Math.ceil(no / each)))) / wide));
  const dots = ({ ok, no }) => {
    const refused = Math.min(no, Math.ceil(no / each)), all = Math.round(ok / each) + refused;
    return svg("svg", { viewBox: `0 0 ${wide * 10} ${rows * 10}`, preserveAspectRatio: "xMidYMax meet", "aria-hidden": "true" }, Array.from({ length: all }, (_, i) =>
      svg("circle", { class: i < all - refused ? "ok" : "no", cx: 5 + 10 * (i % wide), cy: rows * 10 - 5 - 10 * Math.floor(i / wide), r: i < all - refused ? 3.7 : 2.9 })));
  };
  return [h("div", { class: "columns", role: "list", "aria-label": "Scans per day" }, days.map((day, i) =>
    h("div", { class: "column", role: "listitem", tabindex: 0, "aria-label": `${dayName(day.day)}: ${day.ok} allowed, ${day.no} refused`, "data-tip": `${dayName(day.day)}: ${day.ok} allowed, ${day.no} refused` },
      dots(day), h("span", {}, days.length < 10 ? dayName(day.day, { weekday: "short" }) : [0, 10, 20, 29].includes(i) ? dayName(day.day) : "")))), each];
}

function statistics(days, totals) {
  const body = h("div", {}), figure = (n, name) => h("div", {}, h("strong", { class: "digits", "data-count": n }, number(n)), h("span", {}, name));
  let shown = null;
  const paint = length => {
    const now = days.slice(-length), before = days.slice(-2 * length, -length), ok = sum(now, "ok"), no = sum(now, "no"), past = sum(before, "ok");
    const change = past ? Math.round(100 * (ok - past) / past) : null, [chart, each] = columns(now);
    body.replaceChildren(h("div", { class: "figures" }, figure(ok, "allowed"), figure(no, "refused"), change !== null && h("p", { class: "hint" }, `${change >= 0 ? "+" : ""}${change}% entries compared with the ${length} days before`)), chart,
      h("p", { class: "hint chart-key" }, h("i", { class: "key ok" }), "allowed", h("i", { class: "key no" }), "refused", h("span", {}, each > 1 ? `one dot is ${each} scans` : "one dot is one scan")));
    if (shown) {
      body.querySelectorAll("[data-count]").forEach((node, i) => countTo(node, shown[i]));
      grow(chart);
    }
    shown = [ok, no];
  };
  paint(7);
  return h("section", { class: "card stats" }, h("header", {}, h("h2", {}, "Scans per day"), segmented("Period", [[7, "Week"], [30, "Month"]], 7, paint)), body,
    h("div", { class: "pair" }, h("a", { href: "#screens", class: "sub" }, h("strong", {}, `${totals.online} of ${totals.activeScreens}`), "screens online"), h("a", { href: "#rules", class: "sub" }, h("strong", {}, number(totals.rules)), "access rules on")));
}

const LIVE_MS = 8000;
/** The day as a ring, with what it says in words beside it. It stays up to date by itself. */
function dayPanel(ctx, recent, onnew) {
  let day = "", data = null, door = null, asked = 0;
  const title = h("h1", {}, " "), text = h("p", { class: "day-text" }), list = h("div", { class: "day-doors", role: "group", "aria-label": "Show one screen" });
  const total = h("strong", { class: "digits" }), under = h("span", {}), centre = h("div", { class: "ring-centre", "aria-live": "polite" }, total, under), note = h("p", { class: "ring-note" });
  const middle = hour => {
    const scans = door === null ? data.scans : data.scans.filter(scan => scan[1] === door), ok = hour ? hour.ok : scans.filter(scan => scan[2]).length;
    total.textContent = number(ok);
    under.textContent = hour ? hours(hour.hour) : ok === 1 ? "entry" : "entries";
  };
  const ring = dayRing(420, middle);
  const words = () => {
    const live = data.day === data.today, ok = data.scans.filter(scan => scan[2]).length, no = data.scans.length - ok, peak = busiestHour(data.scans);
    const when = live ? "today" : `on ${dayName(data.day, { weekday: "long", day: "numeric", month: "short" })}`;
    title.textContent = !data.scans.length ? (live ? "Quiet so far. The first scan of the day will land here." : `No scans ${when}.`) : `${count(ok, "entry", "entries")} ${when}${peak === null ? "" : `, busiest ${live ? "so far " : ""}around ${String(peak).padStart(2, "0")}:00`}.`;
    const last = live && recent()[0];
    text.textContent = [no ? `${count(no, "scan was", "scans were")} refused.` : data.scans.length ? "Nobody was refused." : "", last ? `Last: ${last.person || "someone unknown"} at ${last.screen || "a screen"}, ${ago(last.at)}.` : ""].filter(Boolean).join(" ");
    const doors = data.doors.map(({ name }, i) => ({ name, i, n: data.scans.filter(scan => scan[1] === i && scan[2]).length })).sort((a, b) => b.n - a.n).slice(0, 4);
    list.replaceChildren(...(doors.length > 1 ? doors : []).map(({ name, i, n }) => h("button", { type: "button", "aria-pressed": String(door === i), onclick: () => { door = door === i ? null : i; ring.only(door); for (const node of list.children) node.setAttribute("aria-pressed", "false"); if (door !== null) list.children[doors.findIndex(item => item.i === door)].setAttribute("aria-pressed", "true"); middle(null); } }, h("span", {}, name || "Unknown"), h("b", {}, number(n)))));
    note.textContent = data.scans.length ? `${ring.each > 1 ? `One dot is ${ring.each} scans` : "One dot is one scan"}. Rings were refused.` : "";
  };
  const load = async (options = {}) => {
    const mine = ++asked, next = await api("day", { day });
    if (mine !== asked) return;
    const before = data, fresh = !before || before.day !== next.day, more = !fresh && next.scans.length !== before.scans.length;
    if (!fresh && !more && next.minute === before.minute) return;
    if (fresh) door = null;
    if (more) await onnew();
    data = next;
    ring.show(next, options);
    middle(null);
    words();
    if (fresh && before) { rise(title); rise(text, 60); cascade(list.children, 100); }
  };
  const node = h("section", { class: "day" }, h("div", { class: "day-words" }, title, text, list, h("div", { class: "actions" }, ctx.can("people.write") && button("Add person", { mark: "plus", kind: "light", onclick: () => editPerson(null, ctx) }))), h("div", { class: "day-ring-side" }, h("div", { class: "ring-holder" }, ring.node, centre), note));
  const follow = async () => {
    await new Promise(done => setTimeout(done, LIVE_MS));
    if (!node.isConnected) return;
    if (!document.hidden && !document.querySelector("dialog[open]")) await load().catch(() => {}); // the next try is soon
    follow();
  };
  follow();
  return { node, load, pick: next => {
    day = next;
    if (node.getBoundingClientRect().bottom < 200) node.scrollIntoView({ behavior: "smooth" }); // on a narrow window the days are below
    return load({ spread: 0.25 });
  } };
}

const EACH_MS = 7000; // how long one thing to look at stays
function attention(alerts, total, screens) {
  const pill = (mark, ...content) => h("div", { class: "pill" }, h("span", { class: "dot" }, icon(mark, 18)), content);
  if (!alerts.length) return h("section", { class: "attention", "aria-label": "Needs attention" }, pill("check", screens ? h("div", {}, h("strong", {}, "All clear"), h("small", {}, "Every screen is online and in use")) : h("a", { href: "#screens" }, h("strong", {}, "Add your first screen"), h("small", {}, "Then add people and a rule that lets them in"))));
  const card = ({ kind, ...alert }) => { const [title, text, href] = ALERTS[kind](alert); return pill("warn", h("a", { href }, h("strong", {}, title), h("small", {}, text))); };
  if (alerts.length === 1) return h("section", { class: "attention", "aria-label": "Needs attention" }, card(alerts[0]));
  let at = 0, clock = null;
  const ring = svg("circle", { cx: 19, cy: 19, r: 17, pathLength: 1 }), note = h("p", {}), deck = h("div", { class: "deck" }, card(alerts[0]));
  const say = () => { note.textContent = `${at + 1} of ${total} to look at`; };
  // The ring shows the time left. It waits while someone reads or is about to click.
  const wind = () => {
    clock?.cancel();
    clock = move(ring, [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: EACH_MS, easing: "linear" });
    if (clock) clock.onfinish = () => holder.isConnected && turn();
    if (holder.matches(":hover, :focus-within")) clock?.pause();
  };
  const turn = () => {
    at = (at + 1) % alerts.length;
    const old = deck.lastChild, next = card(alerts[at]);
    deck.append(next);
    leave(old, { transform: "translateY(-28px) scale(1.04)" });
    move(next, { transform: "translateY(12px) scale(.92)", backgroundColor: "#d4d4d7" }, { duration: 650 });
    rise(next.querySelector("a"), 60);
    say();
    wind();
  };
  const holder = h("section", { class: "attention", "aria-label": "Needs attention" }, h("div", { class: "decks" }, deck, h("button", { type: "button", class: "round next", "aria-label": `Next of ${total}`, onclick: turn }, svg("svg", { viewBox: "0 0 38 38", class: "ring", "aria-hidden": "true" }, ring), icon("right"))), note);
  for (const name of ["pointerenter", "focusin"]) holder.addEventListener(name, () => clock?.pause());
  for (const name of ["pointerleave", "focusout"]) holder.addEventListener(name, () => clock?.playState === "paused" && clock.play());
  say();
  wind();
  return holder;
}

const art = (name, colors = "sky") => h("div", { class: "safety-art" }, mark(name, { size: 92, count: 110, colors, calm: true }).node);
function safety({ lockdown }, { can, me, refresh }) {
  const change = async on => { await api("lockdown", { on }); toast(on ? "Every door is closed" : "Doors work again"); refresh(); };
  if (lockdown) return h("section", { class: "card safety alarm" }, art("lock", ["#ffffff", "#ffd1d4"]), h("div", {}, h("h2", {}, "Lockdown is on"), h("p", {}, "No code opens any door until it is lifted."), can("lockdown") && button("Lift lockdown", { mark: "unlock", kind: "light", onclick: busy(() => change(false)) })));
  if (!me.mfa) return h("section", { class: "card safety" }, art("shield"), h("div", {}, h("h2", {}, "Protect your account"), h("p", {}, "Add a second step to your sign-in."), h("a", { class: "button lavender", href: "#settings" }, icon("shield", 18), "Turn it on")));
  return h("section", { class: "card safety" }, art("shield"), h("div", {}, h("h2", {}, "Lockdown is off"), h("p", {}, "In an emergency, close every door at once."),
    can("lockdown") && button("Lockdown", { mark: "lock", kind: "lavender", onclick: () => confirmDialog("Close every door?", "Nobody will be able to enter with a code, including staff. Make sure there is another way in and out.", "Start lockdown", () => change(true)) })));
}

function calendar(last, onpick) {
  let end = last, chosen = last;
  const title = h("h2", { class: "big" }), row = h("div", { class: "days" }), marker = glider(row);
  const earlier = iconButton("left", "Earlier days", () => turn(-6)), later = iconButton("right", "Later days", () => turn(6));
  const choose = smooth => {
    let on = null;
    for (const node of row.querySelectorAll("button")) {
      node.setAttribute("aria-pressed", String(node.dataset.day === chosen));
      if (node.dataset.day === chosen) on = node;
    }
    marker.to(on, smooth);
  };
  const paint = () => {
    const days = Array.from({ length: 6 }, (_, i) => addDays(end, i - 5)), month = dayName(end, { month: "long", year: "numeric" });
    if (title.textContent !== month) { title.textContent = month; if (title.isConnected) rise(title); }
    later.disabled = end >= last;
    row.replaceChildren(marker.marker, ...days.map(day => h("button", { type: "button", "data-day": day, "aria-label": dayName(day, { dateStyle: "full" }), onclick: () => { chosen = day; choose(true); onpick(day); } }, h("span", {}, dayName(day, { weekday: "short" })), h("b", {}, String(Number(day.slice(8)))))));
    choose(false);
  };
  const turn = by => { end = addDays(end, by); paint(); move(row, { opacity: 0, transform: `translateX(${by * 7}px)` }, { duration: 550 }); };
  paint();
  return h("section", { class: "calendar", "aria-label": "Pick a day" }, h("header", {}, title, h("div", {}, earlier, later)), row);
}

const entryCard = entry => h("article", { class: "entry" }, avatar(entry.person || "?", 38), h("div", {}, h("strong", {}, entry.person || "Unknown"), h("p", {}, entry.ok ? `Entered ${entry.screen}` : `${REASONS[entry.reason] ?? entry.reason}${entry.screen ? ` · ${entry.screen}` : ""}`), h("small", {}, ago(entry.at))), statusTag(entry));

function recent(first) {
  let result = "all", day = "";
  const list = h("div", { class: "entries" }), all = h("a", { href: "#activity", class: "round", "aria-label": "Open the activity log" }, icon("arrow"));
  let asked = 0;
  let latest = first;
  const paint = items => list.replaceChildren(...(items.length ? items.slice(0, 5).map(entryCard) : [h("p", { class: "hint" }, "Nothing here.")]));
  const load = async () => {
    const mine = ++asked;
    const { items } = await api("activity.list", { result, from: day, until: day });
    if (mine !== asked) return;
    paint(items);
    cascade(list.children);
  };
  const tabs = h("div", { class: "tabs" }, [["all", "All"], ["ok", "Allowed"], ["no", "Refused"]].map(([key, label]) => h("button", { type: "button", "data-result": key, onclick: () => { result = key; show(); busyLoad(); } }, label)));
  const line = glider(tabs);
  const show = () => { for (const node of tabs.querySelectorAll("button")) { node.setAttribute("aria-pressed", String(node.dataset.result === result)); if (node.dataset.result === result) line.to(node); } };
  const busyLoad = async () => { try { await load(); } catch (error) { toast(error.message, "bad"); } };
  show();
  paint(first);
  const renew = async () => {
    const { items } = await api("activity.list", { result: "all" });
    const known = new Set(latest.map(({ id }) => id)), news = items.filter(({ id }) => !known.has(id)).length;
    latest = items;
    if (day || result !== "all") return;
    paint(items);
    [...list.children].slice(0, news).forEach(node => pop(node));
  };
  return { node: h("section", {}, h("header", {}, h("h2", {}, "Activity"), all), tabs, list), pick: next => { day = next; return busyLoad(); }, latest: () => latest, renew };
}

export async function overviewPage(ctx) {
  const data = await api("overview");
  const { people, screens, designs, totals } = data;
  const designOf = screen => designs.find(({ id }) => id === screen.designId) ?? DEFAULT_DESIGN;
  const activity = recent(data.recent), today = dayPanel(ctx, activity.latest, activity.renew);
  const pick = async day => { try { await Promise.all([activity.pick(day), today.pick(day)]); } catch (error) { toast(error.message, "bad"); } };
  await today.load();
  return h("div", { class: "overview" },
    h("div", { class: "left" }, today.node, statistics(data.days, totals),
      h("div", { class: "stack" }, attention(data.alerts, data.alertCount, totals.screens), safety(data, ctx),
        h("section", { class: "card members" }, h("header", {}, h("h2", {}, "New people"), h("a", { href: "#people", class: "hint" }, `All ${number(totals.people)}`)),
          people.length ? h("div", { class: "faces" }, people.slice(0, 5).map(({ id, name }) => h("a", { href: `#people/${id}`, "data-key": id, title: name }, avatar(name, 48), h("span", {}, name.split(" ")[0])))) : h("p", { class: "hint" }, "No people yet.")))),
    h("aside", { class: "side" }, calendar(data.today, pick),
      h("section", {}, h("header", {}, h("h2", {}, "Screens"), h("a", { href: "#screens", class: "round", "aria-label": "Open screens" }, icon("arrow"))),
        screens.length ? h("div", { class: "doors", tabindex: 0, "aria-label": "Screens" }, screens.map(screen => h("a", { href: `#screens/${screen.id}`, class: "door-card" }, h("div", { class: "face", style: { background: designOf(screen).colors.background } }, cloud(designOf(screen), { size: 200, hover: true }).node), h("strong", {}, screen.name), h("small", {}, screen.site), screenTag(screen)))) : h("p", { class: "hint" }, "No screens yet.")),
      activity.node));
}

export const screenTag = ({ status, paired, online }) => (status !== "active" ? tag("Off") : !paired ? tag("Not connected", "warn") : online ? tag("Online", "good live") : tag("Offline", "bad"));
