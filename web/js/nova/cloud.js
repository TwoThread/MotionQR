// Nova renderer: a soft, slowly turning cloud of particles. Each particle is
// born at a random spot, drifts a little, fades in and out over a second or
// so and is born again elsewhere. Where it is born follows the code's
// density map (codec.js), so the cloud gathers in soft clumps that carry the
// bits while every single particle keeps moving.
//
// Everything is a pure function of time, so any moment can be drawn again
// (the scanner tests and the sample video rely on that). When the token
// changes, the old cloud fades into the new one over half a second.

import { CORE, DENSE, FEATHER, RIM, RIM_LEVEL, RINGS, SPARSE, SPIN, densityAt, encodeBits } from "./codec.js";

const DUST = 0.03; // faint particles around the cloud, beyond the code
const MAX = 30000; // particles allocated
const SWAP = 0.5; // seconds for one token's cloud to fade into the next

// Particle footprints, precomputed for 4 sizes x 4x4 sub-pixel offsets so a
// particle glides smoothly between pixels without per-pixel maths.
const SIZES = [0.9, 1.3, 1.8, 2.4];
const SUB = 4;
const KERNELS = SIZES.map((s) => {
  const span = Math.ceil(s + 1);
  const w = 2 * span + 1;
  const list = [];
  for (let fy = 0; fy < SUB; fy++) {
    for (let fx = 0; fx < SUB; fx++) {
      const cx = span + (fx + 0.5) / SUB, cy = span + (fy + 0.5) / SUB;
      const k = new Float32Array(w * w);
      for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) k[j * w + i] = Math.min(1, Math.max(0, s + 0.5 - Math.hypot(i + 0.5 - cx, j + 0.5 - cy)));
      list.push(k);
    }
  }
  return { span, w, list };
});

export const THEMES = {
  light: {
    background: [255, 255, 255],
    additive: false,
    palette: [
      [16, 82, 230],
      [28, 104, 248],
      [48, 128, 255],
      [80, 152, 255],
      [10, 62, 204],
      [56, 108, 240],
    ],
  },
  dark: {
    background: [0, 0, 0],
    additive: true,
    palette: [
      [0, 190, 255],
      [0, 140, 255],
      [40, 96, 255],
      [96, 70, 255],
      [0, 215, 255],
      [140, 56, 255],
    ],
  },
};

/** Integer hash -> [0, 1). */
function hash(a, b = 0) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function seededRandom(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/**
 * The cloud as regions: the data cells, the core, the rim and the feathered
 * edge (as thin bands of sectors). Each region gets a fixed number of
 * particles for its density, so a cell's ink is the same in every frame:
 * the particles move, appear and fade, but the clumps that carry the bits
 * do not flicker.
 */
function layout(bits) {
  const regions = [];
  const add = (r0, r1, a0, a1, density) => regions.push({ r0, r1, a0, a1, density });
  add(0, RINGS[0].r0, 0, 2 * Math.PI, CORE);
  let base = 0;
  for (const ring of RINGS) {
    for (let j = 0; j < ring.cells; j++) {
      const w = (2 * Math.PI) / ring.cells;
      add(ring.r0, ring.r1, j * w, (j + 1) * w, bits[base + j] ? DENSE : SPARSE);
    }
    base += ring.cells;
  }
  const bands = [[RIM[0], RIM[1]]];
  for (let k = 0; k < 6; k++) bands.push([RIM[1] + ((FEATHER - RIM[1]) * k) / 6, RIM[1] + ((FEATHER - RIM[1]) * (k + 1)) / 6]);
  for (const [r0, r1] of bands) {
    const mid = (r0 + r1) / 2;
    const density = mid < RIM[1] ? RIM_LEVEL : densityAt(bits, mid, 0);
    for (let j = 0; j < 48; j++) add(r0, r1, (j * Math.PI) / 24, ((j + 1) * Math.PI) / 24, density);
  }
  for (let j = 0; j < 24; j++) add(FEATHER, 1.42, (j * Math.PI) / 12, ((j + 1) * Math.PI) / 12, DUST);
  return regions;
}

// Particles per unit of area x density, so the cloud has about BUDGET
// particles for a token with half its bits set.
const BUDGET = 22000;
const PER_AREA = (() => {
  const half = Array.from({ length: 96 }, (_, k) => k & 1);
  let sum = 0;
  for (const g of layout(half)) sum += ((g.r1 * g.r1 - g.r0 * g.r0) / 2) * (g.a1 - g.a0) * g.density;
  return BUDGET / sum;
})();

/** Slots for one token: which region each particle lives in and its place in the region's rhythm. */
function slotsFor(token) {
  const regions = layout(encodeBits(token));
  const region = [], rank = [], size = [];
  regions.forEach((g, r) => {
    const n = Math.max(1, Math.round(((g.r1 * g.r1 - g.r0 * g.r0) / 2) * (g.a1 - g.a0) * g.density * PER_AREA));
    g.count = n;
    g.life = 0.9 + 0.6 * hash(r, 99);
    for (let k = 0; k < n; k++) region.push(r), rank.push(k), size.push(n);
  });
  // Shuffle so neighbouring particles do not share a region.
  let seed = 7;
  for (const ch of token) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619);
  const rand = seededRandom(seed);
  const order = Array.from(region, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const n = order.length;
  const out = { token, regions, total: n, region: new Uint16Array(n), phase: new Float32Array(n) };
  order.forEach((src, i) => {
    out.region[i] = region[src];
    const g = regions[region[src]];
    // Evenly spread phases: the region's particles fade in and out in turn,
    // so its total brightness stays constant.
    out.phase[i] = ((rank[src] + 0.5) / size[src]) * g.life;
  });
  return out;
}

export class NovaCloud {
  constructor({ size = 720, theme = "light" } = {}) {
    this.size = size;
    this.radius = size * 0.39; // cloud radius in pixels (it fades out by FEATHER times this)
    this.theme = THEMES[theme] ?? THEMES.light;
    this.pixels = new Uint8ClampedArray(size * size * 4);
    this.acc = new Float32Array(size * size * 3);
    // Per-particle looks: size, strength, colour.
    this.dot = new Uint8Array(MAX); // index into SIZES
    this.alpha = new Float32Array(MAX);
    this.color = new Uint8Array(MAX);
    for (let i = 0; i < MAX; i++) {
      this.dot[i] = Math.min(SIZES.length - 1, Math.floor(hash(i, 3) ** 1.6 * SIZES.length));
      this.alpha[i] = 0.65 + 0.35 * hash(i, 4);
      this.color[i] = Math.floor(hash(i, 5) * this.theme.palette.length);
    }
    this.current = null; // slots of the token on show, plus since (s)
    this.previous = null;
  }

  /** Show `token` from time `at` (ms, the clock passed to frame). */
  setToken(token, at = -Infinity) {
    if (this.current?.token === token) return;
    this.previous = this.current;
    this.current = Object.assign(slotsFor(token), { since: at / 1000 });
  }

  /** Where particle i is in token set `set` at time s: {g, cycle, age} or null. */
  static life(set, i, s) {
    if (!set || i >= set.total) return null;
    const g = set.regions[set.region[i]];
    const u = s + set.phase[i];
    const cycle = Math.floor(u / g.life);
    return { g, cycle, age: u - cycle * g.life };
  }

  /** Render the cloud at time t (ms) into this.pixels. */
  frame(t) {
    const { acc, theme } = this;
    const [br, bg, bb] = theme.background;
    if (theme.additive) acc.fill(0);
    else for (let p = 0; p < acc.length; p += 3) (acc[p] = br), (acc[p + 1] = bg), (acc[p + 2] = bb);
    const cur = this.current, prev = this.previous;
    if (cur) {
      const s = t / 1000;
      const rot = SPIN * s;
      const cr = Math.cos(rot), sr = Math.sin(rot);
      for (let i = 0; i < MAX; i++) {
        // After a token change the old cloud fades out and the new one fades
        // in over SWAP seconds, so the code on show changes almost at once
        // without any particle popping.
        const life = NovaCloud.life(cur, i, s);
        if (prev && s - cur.since < SWAP) {
          const k = Math.max(0, (s - cur.since) / SWAP);
          const old = NovaCloud.life(prev, i, s);
          if (old) this.particle(i, old, 1 - k, cr, sr);
          if (life) this.particle(i, life, k, cr, sr);
          continue;
        }
        if (life) this.particle(i, life, 1, cr, sr);
      }
    }
    const px = this.pixels;
    for (let p = 0, q = 0; q < px.length; p += 3, q += 4) {
      px[q] = acc[p];
      px[q + 1] = acc[p + 1];
      px[q + 2] = acc[p + 2];
      px[q + 3] = 255;
    }
  }

  /** Draw particle i in the life `life` ({g, cycle, age}), its strength scaled by `fade`. */
  particle(i, life, fade, cr, sr) {
    const c = this.size / 2;
    const { g, cycle, age } = life;
    const L = g.life;
    // A fresh spot in the region for every life, a little soft at the edges.
    const h1 = hash(i, cycle), h2 = hash(cycle, i), h3 = hash(i + 7919, cycle), h4 = hash(cycle + 104729, i);
    const r = Math.sqrt(g.r0 * g.r0 + h1 * (g.r1 * g.r1 - g.r0 * g.r0));
    const ang = g.a0 + h2 * (g.a1 - g.a0);
    let x = r * Math.cos(ang) + (h3 - 0.5) * 0.035, y = r * Math.sin(ang) + (h4 - 0.5) * 0.035;
    // A slow personal drift across the life.
    const dir = hash(i ^ 0x5bd1e995, cycle) * 2 * Math.PI;
    const d = (0.01 + 0.025 * h3) * (age - L / 2);
    x += d * Math.cos(dir);
    y += d * Math.sin(dir);
    const env = Math.sin((Math.PI * age) / L);
    this.splat(c + (x * cr - y * sr) * this.radius, c + (x * sr + y * cr) * this.radius, this.dot[i], this.alpha[i] * env * env * fade, this.theme.palette[this.color[i]]);
  }

  /** Draw one soft round particle (pixel units). */
  splat(x, y, sizeIndex, a, col) {
    const { size, acc } = this;
    const { span, w, list } = KERNELS[sizeIndex];
    const ix = Math.floor(x), iy = Math.floor(y);
    const k = list[Math.min(SUB - 1, Math.floor((y - iy) * SUB)) * SUB + Math.min(SUB - 1, Math.floor((x - ix) * SUB))];
    const x0 = ix - span, y0 = iy - span;
    if (x0 < 0 || y0 < 0 || x0 + w > size || y0 + w > size) return;
    const additive = this.theme.additive;
    const [r, g, b] = col;
    for (let j = 0; j < w; j++) {
      let p = ((y0 + j) * size + x0) * 3;
      for (let i = 0; i < w; i++, p += 3) {
        const v = k[j * w + i];
        if (v === 0) continue;
        const m = v * a;
        if (additive) {
          // Screen blend: overlapping particles brighten towards their own
          // colour, never past it to white, so dense clumps stay blue.
          acc[p] += (255 - acc[p]) * (r / 255) * m;
          acc[p + 1] += (255 - acc[p + 1]) * (g / 255) * m;
          acc[p + 2] += (255 - acc[p + 2]) * (b / 255) * m;
        } else {
          acc[p] += (r - acc[p]) * m;
          acc[p + 1] += (g - acc[p + 1]) * m;
          acc[p + 2] += (b - acc[p + 2]) * m;
        }
      }
    }
  }

  /**
   * Draw the last frame on a canvas: a soft haze of the cloud first (a
   * blurred, small copy), then the particles on top of it.
   */
  draw(ctx) {
    const { size } = this;
    if (!this.layer) {
      this.layer = document.createElement("canvas");
      this.layer.width = this.layer.height = size;
      this.small = document.createElement("canvas");
      this.small.width = this.small.height = size / 4;
    }
    this.layer.getContext("2d").putImageData(new ImageData(this.pixels, size, size), 0, 0);
    const sg = this.small.getContext("2d");
    sg.clearRect(0, 0, size / 4, size / 4);
    sg.filter = "blur(3px)";
    sg.drawImage(this.layer, 0, 0, size / 4, size / 4);
    sg.filter = "none";
    const dark = this.theme.additive;
    ctx.save();
    ctx.fillStyle = dark ? "#000" : "#fff";
    ctx.fillRect(0, 0, size, size);
    ctx.globalAlpha = dark ? 0.55 : 0.45;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(this.small, 0, 0, size, size);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = dark ? "screen" : "multiply";
    ctx.drawImage(this.layer, 0, 0);
    ctx.restore();
  }

  /** Copy the last frame (RGBA, size x size) into `out`. */
  rasterize(out) {
    out.set(this.pixels);
  }
}

export { FEATHER };
