// One field that finds everything: pages, people, screens and things to do.
// On a phone it is also the menu.
import { api } from "./api.js";
import { h, icon } from "./dom.js";
import { avatar, dialog } from "./ui.js";

const ACTIONS = [
  ["Add a person", "people/new", "plus", "people.write", "new member user"], ["Add a screen", "screens/new", "plus", "screens.write", "new door display"], ["Create a design", "designs/new", "plus", "screens.write", "new look colours"],
  ["Create an access rule", "rules/new", "plus", "rules.write", "new permission hours"], ["Change my password", "settings", "gear", "overview", "account security"],
];
const MOST = 6;

export function openSearch({ pages, can, signOut }) {
  let found = [], at = 0, people = [], screens = [];
  const list = h("div", { class: "found", role: "listbox", id: "found", "aria-label": "Results" });
  const field = h("input", { type: "search", placeholder: "Search people, screens and pages", "aria-label": "Search", role: "combobox", "aria-expanded": "true", "aria-controls": "found", autocomplete: "off", spellcheck: "false", autofocus: !matchMedia("(pointer: coarse)").matches });
  const go = item => { box.close(); if (item.run) item.run(); else location.hash = item.to; };
  const mark = () => {
    [...list.querySelectorAll("[role=option]")].forEach((node, i) => { node.setAttribute("aria-selected", String(i === at)); if (i === at) { field.setAttribute("aria-activedescendant", node.id); node.scrollIntoView({ block: "nearest" }); } });
  };
  const paint = () => {
    const words = field.value.trim().toLowerCase().split(/\s+/).filter(Boolean), fits = text => words.every(word => text.toLowerCase().includes(word));
    const groups = [
      ["Pages", pages.filter(([, label]) => fits(label)).map(([key, label, sign]) => ({ label, sign, to: key }))],
      ["Do", [...ACTIONS.filter(([label,,, permission, more]) => can(permission) && fits(`${label} ${more}`)).map(([label, to, sign]) => ({ label, to, sign })), ...(fits("Sign out") ? [{ label: "Sign out", sign: "out", run: signOut }] : [])]],
    ];
    if (words.length) groups.unshift(
      ["People", people.filter(({ name, email = "", ref = "" }) => fits(`${name} ${email} ${ref}`)).slice(0, MOST).map(({ id, name, email }) => ({ label: name, more: email, face: name, to: `people/${id}` }))],
      ["Screens", screens.filter(({ name, site }) => fits(`${name} ${site}`)).slice(0, MOST).map(({ id, name, site }) => ({ label: name, more: site, sign: "door", to: `screens/${id}` }))]);
    found = [];
    at = 0;
    list.replaceChildren(...groups.filter(([, items]) => items.length).map(([title, items]) => h("div", { role: "group", "aria-label": title }, h("p", {}, title), items.map(item => {
      const i = found.push(item) - 1;
      return h("button", { type: "button", role: "option", id: `found${i}`, tabindex: -1, onclick: () => go(item), onpointermove: () => { if (at !== i) { at = i; mark(); } } }, item.face ? avatar(item.face, 32) : h("span", { class: "sign" }, icon(item.sign, 18)), h("span", {}, item.label, item.more && h("small", {}, item.more)));
    }))));
    if (!found.length) list.replaceChildren(h("p", { class: "none" }, `Nothing matches “${field.value.trim()}”.`));
    mark();
  };
  field.addEventListener("input", paint);
  field.addEventListener("keydown", event => {
    const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (by && found.length) { event.preventDefault(); at = (at + by + found.length) % found.length; mark(); }
    else if (event.key === "Enter" && found[at]) { event.preventDefault(); go(found[at]); }
  });
  paint();
  const box = dialog("Search", [h("div", { class: "search-field" }, icon("search", 20), field), list]);
  box.classList.add("search");
  if (field.autofocus) field.focus();
  const add = (permission, op, take) => can(permission) && api(op).then(data => { take(data); if (field.value) paint(); }).catch(() => {});
  add("people.read", "people.list", data => { people = data.people; });
  add("screens.read", "screens.list", data => { screens = data.screens; });
}
