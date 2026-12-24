// Shared pieces: buttons, dialogs, forms, tables, formatting.
import { h, icon } from "./dom.js";
import { mark } from "./dots.js";
import { cascade, glider, leave, move } from "./motion.js";

export { REASONS } from "./reasons.js";

// ---- formatting ----

export const zone = { name: "UTC" };
const format = (options, at) => new Intl.DateTimeFormat("en-GB", { timeZone: zone.name, ...options }).format(at);
export const clock = at => format({ hour: "2-digit", minute: "2-digit" }, at);
export const dateTime = at => format({ day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }, at);
export const dayName = (day, options = { day: "numeric", month: "short" }) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options }).format(new Date(`${day}T00:00:00Z`));
export const number = n => new Intl.NumberFormat("en-GB").format(n);
export const count = (n, word, many = `${word}s`) => `${number(n)} ${n === 1 ? word : many}`;
export function ago(at) {
  const minutes = Math.round((Date.now() - at) / 60e3);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return minutes < 24 * 60 ? `${Math.floor(minutes / 60)} h ago` : dateTime(at);
}
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

// ---- small pieces ----

export const button = (label, { kind = "", mark, ...props } = {}) => h("button", { type: "button", class: `button ${kind}`, ...props }, mark && icon(mark, 18), label);
export const iconButton = (mark, label, onclick, props = {}) => h("button", { type: "button", class: "round", "aria-label": label, title: label, onclick, ...props }, icon(mark));
export const tag = (label, kind = "") => h("span", { class: `tag ${kind}` }, label);
export const statusTag = entry => tag(entry.ok ? "Allowed" : "Refused", entry.ok ? "good" : "bad");

const TINTS = ["#dcd8ff", "#ffd9e0", "#ffe9b8", "#d3eafd", "#f0dcff", "#ffe0cc"];
export function avatar(name, size = 40) {
  let sum = 0;
  for (const char of name) sum = (sum * 31 + char.codePointAt()) >>> 0;
  const initials = name.split(" ").slice(0, 2).map(part => /[\p{L}\p{N}]/u.exec(part)?.[0] ?? "").join("").toUpperCase();
  return h("span", { class: "avatar", "aria-hidden": "true", style: { background: TINTS[sum % TINTS.length], width: `${size}px`, height: `${size}px`, "font-size": `${size * 0.36}px` } }, initials);
}

export const empty = (title, text, action, sign = "seed") => h("div", { class: "empty" }, mark(sign, { size: 132, count: 120 }).node, h("h3", {}, title), h("p", {}, text), action);

export function toast(message, kind = "good") {
  const node = h("div", { class: `toast ${kind}` }, icon(kind === "good" ? "check" : "warn", 18), message);
  document.getElementById("toasts").append(node);
  move(node, { opacity: 0, transform: "translateY(18px) scale(.92)" }, { duration: 520, easing: "cubic-bezier(.3, 1.4, .5, 1)" });
  setTimeout(() => leave(node, { transform: "translateY(10px) scale(.95)" }), kind === "good" ? 3500 : 7000);
}
export const fail = error => {
  if (!error.code) console.error(error);
  toast(error.code ? error.message : "Something went wrong. Reload the page.", "bad");
};

/** Run work from a button: no double presses, and errors are shown. */
export const busy = work => async event => {
  const node = event.currentTarget;
  node.disabled = true;
  try {
    await work(event);
  } catch (error) {
    fail(error);
  } finally {
    node.disabled = false;
  }
};

export function segmented(label, options, value, onchange) {
  const group = h("div", { class: "segmented", role: "group", "aria-label": label });
  const buttons = options.map(([key, text]) => h("button", { type: "button", onclick: () => { if (key !== value) { value = key; paint(); onchange(key); } } }, text));
  group.append(...buttons);
  const marker = glider(group);
  const paint = () => buttons.forEach((node, i) => {
    const on = options[i][0] === value;
    node.setAttribute("aria-pressed", String(on));
    if (on) marker.to(node);
  });
  paint();
  return group;
}

// ---- forms ----

let nextId = 0;
export function field(name, label, input, hint) {
  const id = `f${++nextId}`;
  input.id = id;
  if (!input.name) input.name = name;
  input.setAttribute("aria-describedby", `${id}e`);
  return h("div", { class: "field", "data-field": name }, h("label", { for: id }, label), input, hint && h("p", { class: "hint" }, hint), h("p", { class: "error", id: `${id}e` }));
}
export const input = (props = {}) => h("input", { type: "text", autocomplete: "off", ...props });
/** Seconds that a code stays on a screen. Empty, where allowed, means the default. */
export const codeTime = (value, fallback) => field("codeSeconds", "New code every, in seconds", input({ type: "number", inputmode: "numeric", min: 10, max: 300, step: 1, value: value ?? "", placeholder: fallback ? `${fallback}, as in Settings` : "" }),
  `10 to 300.${fallback ? " Leave empty to follow Settings." : ""} A used code always changes at once and never works again. The longer an unused code stays, the more time there is to pass it on by live video.`);
export const select = (options, value, props = {}) => h("select", props, options.map(([key, label]) => h("option", { value: key, selected: key === value }, label)));
export const toggle = (name, label, checked, hint) => h("label", { class: "toggle" }, h("input", { type: "checkbox", role: "switch", name, checked }), h("span", {}, h("strong", {}, label), hint && h("small", {}, hint)));

/** Chips to pick several of `options` ([key, label]). Long lists can be searched. */
export function picker(name, label, options, chosen, none) {
  const picked = new Set(chosen);
  const list = h("div", { class: "chips" });
  const paint = (words = "") => {
    const found = options.filter(([key, text]) => picked.has(key) || text.toLowerCase().includes(words.toLowerCase()));
    list.replaceChildren(...found.slice(0, 40).map(([key, text]) =>
      h("button", { type: "button", class: "chip", "aria-pressed": String(picked.has(key)), onclick: event => {
        if (!picked.delete(key)) picked.add(key);
        event.currentTarget.setAttribute("aria-pressed", String(picked.has(key)));
      } }, text)), found.length > 40 ? h("span", { class: "hint" }, `${found.length - 40} more. Search to find them.`) : "");
  };
  paint();
  const node = h("div", { class: "field", "data-field": name, role: "group", "aria-label": label }, h("span", { class: "label" }, label),
    options.length > 12 && h("input", { type: "search", placeholder: "Search", "aria-label": `Search ${label.toLowerCase()}`, oninput: event => paint(event.target.value) }),
    options.length ? list : h("p", { class: "hint" }, none), h("p", { class: "error" }));
  return { node, value: () => [...picked] };
}

/** Show the server's complaint beside the field it is about. */
export function showError(form, error) {
  for (const node of form.querySelectorAll(".error")) node.textContent = "";
  for (const node of form.querySelectorAll("[aria-invalid]")) node.removeAttribute("aria-invalid");
  if (!error) return;
  if (!error.code) console.error(error);
  const holder = error.field && form.querySelector(`[data-field="${CSS.escape(error.field)}"]`);
  if (holder) {
    holder.querySelector(".error").textContent = error.message;
    const control = holder.querySelector("input, select, textarea");
    control?.setAttribute("aria-invalid", "true");
    control?.focus();
  } else form.querySelector(".form-error").textContent = error.code ? error.message : "Something went wrong. Reload the page.";
}

export function form(fields, submitLabel, onsubmit, extra) {
  const submit = h("button", { class: "button primary", type: "submit" }, submitLabel);
  const node = h("form", { novalidate: true, onsubmit: async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    showError(node);
    try {
      await onsubmit(Object.fromEntries(new FormData(node)), node);
    } catch (error) {
      showError(node, error);
    } finally {
      submit.disabled = false;
    }
  } }, fields, h("p", { class: "error form-error", role: "alert" }), h("div", { class: "actions" }, submit, extra));
  return node;
}

// ---- dialogs: the browser's own, so focus is kept inside and Escape closes ----

export function dialog(title, content, { wide = false, onclose } = {}) {
  const node = h("dialog", { class: wide ? "wide" : "", "aria-label": title }, h("header", {}, h("h2", {}, title), iconButton("close", "Close", () => node.close())), h("div", { class: "body" }, content));
  node.addEventListener("close", () => { setTimeout(() => node.remove(), 250); onclose?.(); }); // after it has faded, see admin.css
  let pressed = null; // a drag that ends on the backdrop must not close a form
  node.addEventListener("pointerdown", event => { pressed = event.target; });
  node.addEventListener("click", event => { if (event.target === node && pressed === node) node.close(); });
  document.body.append(node);
  node.showModal();
  const body = node.querySelector(".body"), list = body.querySelector("form") ?? body;
  cascade([...body.children].flatMap(child => (child === list ? [...child.children] : child.contains(list) ? [] : [child])), 50, 30);
  return node;
}

export function confirmDialog(title, text, label, work) {
  const go = h("button", { type: "button", class: "button danger", onclick: busy(async () => { await work(); node.close(); }) }, label);
  const node = dialog(title, [h("p", {}, text), h("div", { class: "actions" }, go, button("Cancel", { onclick: () => node.close() }))]);
}

export async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied");
  } catch {
    toast("Could not copy. Select the text and copy it.", "bad");
  }
}

export const secretBox = text => h("div", { class: "secret" }, h("code", { tabindex: 0 }, text), iconButton("copy", "Copy", () => copy(text)));

// ---- tables ----

/** columns: [[title, record => content, class]]. Pages in the browser. */
export function table(caption, columns, records, onopen, perPage = 20) {
  let page = 0;
  const holder = h("div", { class: "table" });
  const paint = turned => {
    const pages = Math.ceil(records.length / perPage);
    holder.replaceChildren(
      h("table", {}, h("caption", { class: "hidden" }, caption),
        h("thead", {}, h("tr", {}, columns.map(([title,, kind]) => h("th", { scope: "col", class: kind }, title)))),
        h("tbody", {}, records.slice(page && page * perPage, (page + 1) * perPage).map(record =>
          h("tr", { "data-key": record.id, ...(onopen && { class: "opens", onclick: event => { if (!event.target.closest("button")) onopen(record); } }) }, columns.map(([title, cell, kind], i) => {
            const found = cell(record), content = Array.isArray(found) ? h("div", {}, found) : found; // one box, so that it wraps on a phone
            return h("td", { class: kind, "data-title": title }, i === 0 && onopen ? h("button", { type: "button", class: "cell", onclick: () => onopen(record) }, content) : content);
          }))))),
      pages > 1 ? h("div", { class: "pager" }, `${page * perPage + 1}–${Math.min(records.length, (page + 1) * perPage)} of ${number(records.length)}`,
        iconButton("left", "Previous page", () => { page--; paint(true); }, { disabled: page === 0 }), iconButton("right", "Next page", () => { page++; paint(true); }, { disabled: page === pages - 1 })) : "");
    if (turned) cascade(holder.querySelectorAll("tbody tr"), 0, 25);
  };
  paint();
  return holder;
}

/** Text for a CSV cell. A leading = + - @ would run as a formula in Excel. */
const csvCell = value => {
  const text = String(value ?? "");
  return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
};
export function saveCsv(name, rows) {
  const url = URL.createObjectURL(new Blob(["\ufeff", rows.map(row => row.map(csvCell).join(",")).join("\r\n")], { type: "text/csv" }));
  h("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Heading of a page with its actions. */
export const pageHead = (title, text, ...actions) => h("header", { class: "page-head" }, h("div", {}, h("h1", {}, title), h("p", {}, text)), h("div", { class: "actions" }, actions));
