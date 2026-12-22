// The dashboard's movement: how pages come in, numbers count, charts grow and
// markers glide. Everything is on the page from the start and only its way in
// is animated, so nothing depends on an animation to be readable or to work.
// People who ask their system for less motion get none of it.
import { h } from "./dom.js";

const less = matchMedia("(prefers-reduced-motion: reduce)");
const OUT = "cubic-bezier(.2, .9, .25, 1)", SPRING = "cubic-bezier(.3, 1.5, .5, 1)";

/** Animate `node` to where it is anyway. Returns null when motion is off. */
export function move(node, from, { easing = OUT, duration = 600, ...options } = {}) {
  if (!node || less.matches) return null;
  return node.animate(Array.isArray(from) ? from : [from, {}], { fill: "backwards", easing, duration, ...options });
}

export const rise = (node, delay = 0) => move(node, { opacity: 0, transform: "translateY(12px)", ...(node.querySelector("canvas") ? {} : { filter: "blur(5px)" }) }, { delay, duration: 650 });
export const pop = (node, delay = 0) => move(node, { opacity: 0, transform: "scale(.6)" }, { delay, duration: 520, easing: SPRING });
/** Several things, one after the other. A long list does not keep anyone waiting. */
export const cascade = (nodes, delay = 0, step = 55) => [...nodes].slice(0, 14).forEach((node, i) => rise(node, delay + i * step));

/** Animate `node` away and take it off the page. */
export function leave(node, to) {
  const way = move(node, [{}, { opacity: 0, ...to }], { duration: 320, fill: "forwards" });
  node.inert = true;
  if (way) way.onfinish = () => node.remove();
  else node.remove();
}

/** Run `start` when `node` is first seen, for charts further down the page. */
function whenSeen(node, start) {
  const watch = new IntersectionObserver(entries => {
    if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
    watch.disconnect();
    start();
  }, { threshold: 0.2 });
  watch.observe(node);
}

// ---- numbers ----

const format = new Intl.NumberFormat("en-GB");
const counting = new WeakMap();
/** Count up or down to the number that `node` shows. */
export function countTo(node, from = 0, delay = 0) {
  const to = Number(node.dataset.count), run = {};
  counting.set(node, run);
  if (less.matches || from === to) return;
  const wide = node.offsetWidth, began = performance.now() + delay;
  node.style.minWidth = `${wide}px`; // or what stands beside it would jitter
  const step = now => {
    if (counting.get(node) !== run) return;
    const part = Math.min(1, Math.max(0, (now - began) / 950));
    node.textContent = format.format(Math.round(to + (from - to) * (1 - part) ** 4));
    if (part < 1) requestAnimationFrame(step);
    else node.style.minWidth = "";
  };
  step(began);
}

// ---- charts ----

/** Let the bars of a chart grow from their base. */
export function grow(chart, delay = 0) {
  if (less.matches) return;
  const flat = chart.matches(".split"), stacked = chart.matches(".columns"), round = flat ? 6 : stacked ? 0 : 14;
  const bars = [...chart.querySelectorAll("i")], step = Math.min(90, 420 / bars.length), base = flat ? "0 100% 0 0" : "100% 0 0 0";
  const ways = bars.map((bar, i) => move(bar, [{ clipPath: `inset(${base} round ${round}px)` }, { clipPath: `inset(0 round ${round}px)` }],
    { duration: 850, delay: delay + i * step + (stacked && bar.matches(".no") ? 300 : 0) })); // the upper part follows the lower one
  ways.push(...[...chart.querySelectorAll(".top b")].map(badge => pop(badge, delay + 750)));
  for (const way of ways) way.pause();
  whenSeen(chart, () => { for (const way of ways) way.play(); });
}

// ---- markers ----

/**
 * One marker for a group of buttons, that glides to the chosen one. It has to
 * stay among the children of `group`. Call the result with the chosen button.
 */
export function glider(group) {
  const marker = h("i", { class: "marker", "aria-hidden": "true" });
  let target = null;
  const place = smooth => {
    marker.classList.toggle("still", !smooth);
    marker.classList.toggle("none", !target);
    if (target) for (const [name, size] of [["--x", target.offsetLeft], ["--y", target.offsetTop], ["--w", target.offsetWidth], ["--h", target.offsetHeight]]) marker.style.setProperty(name, `${size}px`);
    if (!smooth) { marker.getBoundingClientRect(); marker.classList.remove("still"); }
  };
  group.prepend(marker);
  new ResizeObserver(() => place(false)).observe(group);
  const to = (next, smooth = true) => { smooth &&= Boolean(target); target = next; if (group.isConnected) place(smooth); };
  return { marker, to };
}

// ---- pages ----

/** The words of a heading come in one by one. Afterwards it is plain text again. */
function speak(heading, delay) {
  const text = heading.textContent;
  if (less.matches || !text) return;
  const words = text.split(" ").map(word => h("span", { class: "word" }, word));
  heading.replaceChildren(...words.flatMap((word, i) => (i ? [" ", word] : [word])));
  const ways = words.map((word, i) => move(word, { opacity: 0, transform: "translateY(.75em) rotate(2deg)", filter: "blur(9px)" }, { delay: delay + Math.min(i, 8) * 70, duration: 850 }));
  ways.at(-1).onfinish = () => { heading.textContent = text; };
}

const BLOCKS = ".page-head, .filters, .hero, .attention, .card, .side > *";
const LISTS = ".faces, .doors, .entries, .group-list, .design-grid, .safety > div:last-child, .page-head > div, .hero > div, form";

/** What comes in one after the other inside a block. */
function parts(block) {
  const rows = block.querySelectorAll("tbody tr");
  if (rows.length) return [...rows];
  return [...block.children].flatMap(child => (child.matches(LISTS) ? [...child.children] : [child])).filter(child => !child.matches("h1, .cloud, .safety-art"));
}

/** Bring in a page that was just put into `holder`. */
export function enter(holder) {
  if (less.matches) return;
  const all = [...holder.querySelectorAll(BLOCKS)], blocks = all.filter(block => !block.parentElement.closest(BLOCKS));
  blocks.forEach((block, i) => {
    const delay = Math.min(i, 9) * 60, inside = delay + 200;
    if (!block.matches(".page-head, .filters")) move(block, { opacity: 0, transform: "translateY(22px) scale(.97)" }, { delay, duration: 700 });
    for (const heading of block.querySelectorAll("h1")) speak(heading, delay + 60);
    cascade(parts(block), inside, 60);
    move(block.querySelector(":scope > .cloud"), { opacity: 0, transform: "rotate(-80deg) scale(.5)" }, { delay: inside, duration: 1500 });
    move(block.querySelector(".safety-art"), [{ clipPath: "inset(100% 0 0 round 18px)" }, { clipPath: "inset(0 round 18px)" }], { delay: inside, duration: 900 });
    for (const chart of block.querySelectorAll(".split, .bars, .columns")) grow(chart, inside + 150);
    for (const node of block.querySelectorAll("[data-count]")) countTo(node, 0, inside + 100);
  });
}

/** The bar at the side unrolls and its icons follow. On a phone it slides up. */
export function enterRail(rail) {
  const below = matchMedia("(max-width: 820px)").matches;
  if (below) move(rail, { transform: "translateY(90px)" }, { duration: 700 });
  else move(rail, [{ clipPath: "inset(0 0 100% round 34px)" }, { clipPath: "inset(0 round 34px)" }], { duration: 950 });
  move(rail.querySelector(".rail-logo svg"), { opacity: 0, transform: "rotate(-140deg) scale(.3)" }, { delay: 180, duration: 1000 });
  rail.querySelectorAll(".rail-links a, .rail > button").forEach((item, i) => move(item, { opacity: 0, transform: below ? "translateY(20px)" : "translateX(-26px)" }, { delay: 260 + i * 55 }));
}

export function enterSignIn(page) {
  const card = page.querySelector(".auth-card"), title = card?.querySelector("h1");
  if (!card) return;
  if (title) speak(title, 120);
  cascade([...card.children].filter(node => node !== title), 80, 80);
  move(page.querySelector(".auth-art"), { opacity: 0, transform: "scale(.97)" }, { duration: 800 });
  move(page.querySelector(".auth-art .cloud"), { opacity: 0, transform: "rotate(-60deg) scale(.6)" }, { delay: 150, duration: 1600 });
}

const keyed = holder => [...holder.querySelectorAll("[data-key]")];
export const keysIn = holder => new Set(keyed(holder).map(node => node.dataset.key));
/** After a change on the same page: only what was not there before stands out. */
export function welcome(holder, before) {
  if (!before.size) return;
  for (const node of keyed(holder).filter(({ dataset }) => !before.has(dataset.key))) {
    if (node.matches("tr")) move(node, { opacity: 0, backgroundColor: "#d0c8ee" }, { duration: 1400 });
    else pop(node, 100);
  }
}
