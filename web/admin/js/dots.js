// The dots that carry the codes also draw everything else that has something
// to say: a door that opens, a pass that is checked, a day of entries. One set
// of dots stays on the page and settles into each next picture.
import { h, pathOf } from "./dom.js";

const { PI, sin, cos, sqrt, min, max, hypot } = Math;
const GOLDEN = PI * (3 - sqrt(5));
const less = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)") ?? { matches: true }; // tests have no window

/** The colours of the hours, from midnight to midnight. Also the look of a mark. */
const SKY = ["#6a55ff", "#8a5cff", "#ff6fae", "#ffc24a", "#ffd95a", "#ff9a4d", "#ff5b6e", "#b455ff", "#6a55ff"].map(hex => rgb(hex));
export function rgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}
/** `part` of a day, 0 to 1. */
export function sky(part) {
  const at = ((part % 1) + 1) % 1 * (SKY.length - 1), i = Math.floor(at);
  return SKY[i].map((v, k) => v + (SKY[i + 1][k] - v) * (at - i));
}
const css = ([r, g, b], a = 1) => `rgb(${r | 0} ${g | 0} ${b | 0} / ${a})`;

const running = new Set();
let frame = 0;
function tick(now) {
  frame = 0;
  for (const swarm of running) if (!swarm.step(now)) running.delete(swarm);
  if (running.size) frame = requestAnimationFrame(tick);
}

/**
 * Dots on a canvas. `set` gives them their next places: { x, y, r, color,
 * hollow, dim } in units of the canvas, 0 to 1. Dots that are already there
 * move to the nearest free place, so a picture turns into the next one.
 */
export class Swarm {
  constructor(size, { label = "", under, className = "dots" } = {}) {
    const scale = min(3, max(2, devicePixelRatio || 1));
    this.node = h("canvas", { class: className, width: size * scale, height: size * scale, ...(label ? { role: "img", "aria-label": label } : { "aria-hidden": "true" }) });
    this.g = this.node.getContext("2d");
    this.under = under; // drawn below the dots
    this.dots = [];
    this.alive = null; // (dot, seconds) => [dx, dy, grow], for a picture that keeps moving
    this.last = 0;
  }

  set(places, { still = less.matches, from = [0.5, 0.5], spread = 0.35 } = {}) {
    const old = this.dots.filter(dot => !dot.gone), free = new Set(old), kept = [];
    // Each place takes the nearest dot that is left. Going through the places in
    // a scattered order shares the long ways out evenly.
    const order = places.map((_, i) => i).sort((a, b) => (a * 0.618034) % 1 - (b * 0.618034) % 1);
    for (const i of order) {
      const place = places[i];
      let best = null, least = Infinity;
      if (places.length * old.length < 4e5) for (const dot of free) {
        const d = (dot.x - place.x) ** 2 + (dot.y - place.y) ** 2 + (dot.id === place.id && place.id !== undefined ? -9 : 0);
        if (d < least) { least = d; best = dot; }
      } else best = free.values().next().value;
      if (best) free.delete(best);
      else {
        const source = old.length && !place.id ? old[i % old.length] : { x: from[0], y: from[1] };
        best = { x: source.x, y: source.y, vx: 0, vy: 0, r: 0, color: place.color };
      }
      kept.push(Object.assign(best, { to: place, id: place.id, wait: still ? 0 : spread * ((i * 0.618034) % 1), gone: false }));
    }
    for (const dot of free) kept.push(Object.assign(dot, { to: { ...dot.to, r: 0 }, wait: 0, gone: true }));
    this.dots = kept;
    if (still) for (const dot of kept) Object.assign(dot, { x: dot.to.x, y: dot.to.y, r: dot.to.r, vx: 0, vy: 0, color: dot.to.color });
    this.wake();
  }

  wake() {
    if (less.matches) return this.paint(0);
    running.add(this);
    frame ||= requestAnimationFrame(tick);
  }

  /** Springs. Returns false once every dot has arrived. */
  step(now) {
    const seen = this.node.isConnected && this.node.checkVisibility();
    if (!seen) { this.last = 0; this.missed = (this.missed ?? 0) + 1; return this.missed < 240; }
    this.missed = 0;
    const dt = min(0.034, this.last ? (now - this.last) / 1000 : 0.016);
    this.last = now;
    let moving = false;
    for (const dot of this.dots) {
      if ((dot.wait -= dt) > 0) { moving = true; continue; }
      const { to } = dot, dx = to.x - dot.x, dy = to.y - dot.y;
      dot.vx += (dx * 92 - dot.vx * 15) * dt;
      dot.vy += (dy * 92 - dot.vy * 15) * dt;
      dot.x += dot.vx * dt;
      dot.y += dot.vy * dt;
      const ease = 1 - Math.exp(-8 * dt);
      dot.r += (to.r - dot.r) * ease;
      dot.color = dot.color.map((v, k) => v + (to.color[k] - v) * ease);
      if (hypot(dx, dy) > 4e-4 || hypot(dot.vx, dot.vy) > 1e-3 || Math.abs(to.r - dot.r) > 1e-4) moving = true;
    }
    this.dots = this.dots.filter(dot => !dot.gone || dot.r > 3e-4);
    // Once settled it only sways, and half the frames are enough for that.
    if (moving || !(now - this.painted < 30)) { this.painted = now; this.paint(now / 1000); }
    if (!moving && !this.alive) this.last = 0;
    return moving || Boolean(this.alive);
  }

  paint(seconds = this.last / 1000) {
    const { g } = this, n = g.canvas.width;
    g.clearRect(0, 0, n, n);
    this.under?.(g, n, seconds);
    for (const dot of this.dots) {
      const [mx, my, grow] = this.alive && !less.matches ? this.alive(dot, seconds) : [0, 0, 1];
      const x = (dot.x + mx) * n, y = (dot.y + my) * n, r = dot.r * grow * n, shade = dot.to.dim ? 0.16 : 1;
      if (r < 0.2) continue;
      g.beginPath();
      if (dot.to.hollow) {
        g.lineWidth = r * 0.55;
        g.strokeStyle = css(dot.color, shade);
        g.arc(x, y, r * 0.74, 0, 2 * PI);
        g.stroke();
      } else {
        g.fillStyle = css(dot.color, shade);
        g.arc(x, y, r, 0, 2 * PI);
        g.fill();
      }
    }
  }
}

// ---- marks ----

/** Points along the lines of an icon, several abreast where the line is short. */
const tracks = new Map();
function trace(name, count) {
  const key = `${name} ${count}`;
  if (tracks.has(key)) return tracks.get(key);
  const path = pathOf(name), length = path.getTotalLength(), pitch = 1.12, answer = ["check", "close"].includes(name);
  const lanes = min(answer || count > 500 ? 5 : 3, max(1, Math.round(count * pitch / length)));
  const each = Math.floor(count / lanes), points = [];
  for (let lane = 0; lane < lanes; lane++) for (let i = 0; i < each; i++) {
    const at = length * (i + 0.5) / each, p = path.getPointAtLength(at);
    const a = path.getPointAtLength(max(0, at - 0.15)), b = path.getPointAtLength(min(length, at + 0.15));
    const long = hypot(b.x - a.x, b.y - a.y) || 1, off = (lane - (lanes - 1) / 2) * min(pitch, length / each * 1.02);
    points.push([p.x - (b.y - a.y) / long * off, p.y + (b.x - a.x) / long * off]);
  }
  const step = min(pitch, length / each), size = answer ? 1.35 : 1; // small among the icons, but it is the answer
  const result = { points: points.map(([x, y]) => [0.5 + (x / 24 - 0.5) * size, 0.5 + (y / 24 - 0.5) * size]), r: min(0.47, step * 0.42) / 24 * size };
  tracks.set(key, result);
  return result;
}

const seed = count => ({ points: Array.from({ length: count }, (_, i) => {
  const r = 0.4 * sqrt((i + 0.5) / count);
  return [0.5 + r * cos(i * GOLDEN), 0.5 + r * sin(i * GOLDEN)];
}), r: 0.4 / sqrt(count) * 0.62 });
const ring = count => {
  const rows = 3, each = Math.floor(count / rows);
  return { points: Array.from({ length: rows * each }, (_, i) => {
    const r = 0.4 - 0.036 * (i % rows), a = 2 * PI * (Math.floor(i / rows) + (i % rows) / 2) / each;
    return [0.5 + r * cos(a), 0.5 + r * sin(a)];
  }), r: 0.012 };
};

/** Two rows around the edge, with room for a picture inside. */
const halo = count => ({ points: Array.from({ length: count }, (_, i) => {
  const r = i % 2 ? 0.486 : 0.468, a = 2 * PI * i / count;
  return [0.5 + r * cos(a), 0.5 + r * sin(a)];
}), r: 0.0062 });

const PICTURES = { seed, ring, halo };
const breathe = (dot, t) => {
  const x = dot.to.x - 0.5, y = dot.to.y - 0.5, r = hypot(x, y), wave = sin(9 * r - 2.1 * t + 2 * Math.atan2(y, x));
  return [x * 0.05 * wave, y * 0.05 * wave, 1 + 0.3 * wave];
};
const circle = (dot, t) => {
  const x = dot.to.x - 0.5, y = dot.to.y - 0.5, a = 0.9 * t, wave = sin(3 * Math.atan2(y, x) - 4 * t);
  return [x * cos(a) - y * sin(a) - x + 0.03 * x * wave, x * sin(a) + y * cos(a) - y + 0.03 * y * wave, 1 + 0.45 * wave];
};
const rest = (dot, t) => { const wave = sin(6 * (dot.to.x + dot.to.y) - 1.6 * t); return [0, 0.003 * wave, 1 + 0.1 * wave]; };

/** "sky", for dark grounds, or from one colour at the top left to another at the bottom right, or through the hours. */
function tint(colors) {
  if (colors === "sky") return (x, y) => sky(0.95 + 0.5 * (x + y) / 2 + 0.1 * sin(5 * x));
  const [from, to] = [colors[0], colors[1] ?? colors[0]].map(rgb);
  return (x, y) => from.map((v, k) => v + (to[k] - v) * min(1, max(0, (x + y) / 2)));
}

/**
 * A mark made of dots: "seed", "ring", "halo" or the name of an icon. `to` turns it
 * into another one. It keeps moving a little, unless `calm`.
 */
export function mark(name, { size = 120, count = 90, colors = ["#492fea", "#e0355f"], calm = false, label } = {}) {
  const swarm = new Swarm(size, { label });
  let shown = name, worn = colors;
  /** `next` can be null, to change only the colours. */
  const to = (next, { colors: paint = worn, still } = {}) => {
    next ??= shown;
    [shown, worn] = [next, paint];
    const { points, r } = PICTURES[next]?.(count) ?? trace(next, count), color = tint(paint);
    swarm.alive = calm ? null : next === "seed" ? breathe : next === "ring" || next === "halo" ? circle : rest;
    swarm.set(points.map(([x, y]) => ({ x, y, r, color: color(x, y) })), { still });
  };
  to(name);
  return { node: swarm.node, to, swarm };
}
