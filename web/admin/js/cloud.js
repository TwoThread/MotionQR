// Live previews of the codes. They are drawn by the same code as the real
// screens, but show random IDs that open nothing.
import { grayscale } from "/js/common.js";
import { draw } from "/space/art.js";
import { newId, patterns } from "/space/format.js";
import { SpaceReader } from "/space/reader.js";
import { h } from "./dom.js";

export const DEFAULT_DESIGN = { shape: "Cloud", motion: "Orbit", speed: 1, colors: { start: "#33a5ef", end: "#3381da", background: "#ffffff" } };
// The colours are copied because Sphere only looks at them again when it gets a new object.
export const toArt = design => ({ shape: design.shape, motion: design.motion, speed: design.speed, colors: { [design.shape]: { ...design.colors } } });

const still = matchMedia("(prefers-reduced-motion: reduce)");
const live = new Set();
let running = false;

function tick(now) {
  running = false;
  for (const cloud of live) {
    if (!cloud.node.isConnected) { live.delete(cloud); continue; }
    if (cloud.moving() && now - cloud.last > 30) cloud.paint(now);
  }
  start();
}
function start() {
  if (running || !live.size) return;
  running = true;
  requestAnimationFrame(tick);
}

/** A canvas showing `design`. It moves all the time, or only under the pointer,
    after `rest` milliseconds, so that a page can come in without the work of drawing it. */
export function cloud(design, { size = 320, hover = false, rest = 0, label = "" } = {}) {
  const node = h("canvas", { width: size, height: size, class: "cloud", ...(label ? { role: "img", "aria-label": label } : { "aria-hidden": "true" }) });
  const g = node.getContext("2d"), frames = patterns(newId());
  let art = toArt(design), over = false;
  const from = performance.now() + rest;
  let time = Math.random() * 20; // runs only while it moves, so it goes on from where it stood
  const self = {
    node, last: 0,
    moving: () => !still.matches && performance.now() > from && (!hover || over) && node.checkVisibility(),
    paint(now) { time += Math.min(now - self.last, 60) / 1000; self.last = now; draw(g, frames, art, time); },
    show(next) { art = toArt(next); self.paint(performance.now()); },
  };
  if (hover) for (const [name, value] of [["pointerenter", true], ["pointerleave", false]]) node.addEventListener(name, () => { over = value; });
  self.paint(performance.now());
  live.add(self);
  setTimeout(start); // once it is on the page
  return self;
}

// A camera's view of the screen: smaller, dimmer, with noise.
function film(gray, n, { cover, gain, noise }) {
  const out = new Uint8Array(n * n);
  for (let v = 0; v < n; v++) for (let u = 0; u < n; u++) {
    const x = Math.floor((u - n / 2) / cover + n / 2), y = Math.floor((v - n / 2) / cover + n / 2);
    const inside = x >= 0 && y >= 0 && x < n - 1 && y < n - 1, p = y * n + x;
    const light = inside ? (gray[p] + gray[p + 1] + gray[p + n] + gray[p + n + 1]) / 4 : 16;
    out[v * n + u] = Math.max(0, Math.min(255, light * gain + 8 + noise * (Math.random() + Math.random() - 1)));
  }
  return out;
}

const VIEWS = { good: { cover: 0.8, gain: 0.9, noise: 6 }, poor: { cover: 0.5, gain: 0.55, noise: 14 } };

/** Seconds until the real reader reads this design in each simulated view, or null. */
export async function testScan(design) {
  const n = 480, art = toArt(design), result = {};
  const g = h("canvas", { width: n, height: n }).getContext("2d", { willReadFrequently: true });
  for (const [name, view] of Object.entries(VIEWS)) {
    const id = newId(), frames = patterns(id), reader = new SpaceReader();
    result[name] = null;
    for (let i = 0; i < 90 && result[name] === null; i++) {
      draw(g, frames, art, 1.2 + i / 30);
      const read = reader.push(film(grayscale(g.getImageData(0, 0, n, n).data), n, view), n, 1000 * i / 30);
      if (read?.key === id) result[name] = (i + 1) / 30;
      if (i % 4 === 3) await new Promise(done => setTimeout(done)); // keep the page responsive
    }
  }
  return result;
}
