// Nova reader: finds the dot sphere in a camera frame, locates the white
// marker sector, reads the colour of every cell and accumulates the looping
// symbols until the Reed-Solomon block decodes.

import { BINS, shape } from "./shape.js";
import { DATA_BITS, DATA_FIRST, INDEX_CELLS, RINGS, RING_SPLIT, SECTORS, SYMBOLS, decodeBits } from "./codec.js";

const PER_SECTOR = BINS / SECTORS;
const TAU = 2 * Math.PI;
const DECAY = 0.8; // weight kept by older observations of the same symbol
const INNER = [0.2, RING_SPLIT - 0.12];
const OUTER = [RING_SPLIT + 0.12, 0.97];

/**
 * Measure one RGBA frame (n x n). Returns null when no code is in view,
 * {stable: false} during a colour change, or {symbol, soft, confidence}.
 */
export function analyze(rgba, n) {
  const px = n * n;
  // Brightness and the level that separates dots from the background.
  const lum = new Uint8Array(px);
  const hist = new Uint32Array(256);
  for (let i = 0, o = 0; i < px; i++, o += 4) {
    const m = Math.max(rgba[o], rgba[o + 1], rgba[o + 2]);
    lum[i] = m;
    hist[m]++;
  }
  let acc = 0;
  let p99 = 255;
  for (let v = 255; v >= 0; v--) {
    acc += hist[v];
    if (acc >= px * 0.0025) { // the brightest 0.25%: a far-away code covers little of the view
      p99 = v;
      break;
    }
  }
  // Background: the 5th percentile, which is the screen's black around and
  // between the dots (or a dark room).
  let bg = 0;
  for (let v = 0, c = 0; v < 256; v++) {
    c += hist[v];
    if (c >= px * 0.05) {
      bg = v;
      break;
    }
  }
  if (p99 < bg + 40) return null;
  const cut = bg + Math.max(15, (p99 - bg) * 0.2);
  // The outline uses a blurred mask with a low cut, so that it covers every
  // dot rather than only the brightest clusters.
  const blurred = new Uint8Array(px);
  for (let y = 1; y < n - 1; y++) {
    for (let x = 1; x < n - 1; x++) {
      const i = y * n + x;
      blurred[i] = (lum[i - n - 1] + lum[i - n] + lum[i - n + 1] + lum[i - 1] + lum[i] + lum[i + 1] + lum[i + n - 1] + lum[i + n] + lum[i + n + 1]) / 9;
    }
  }
  const edgeCut = bg + Math.max(12, (p99 - bg) * 0.12);

  // The sphere is the largest bright island near the middle of the view that
  // does not touch the edge. The screen's black border separates it from a
  // lit room, lamps or windows, which form other islands and are ignored.
  const label = new Int32Array(px).fill(-1);
  const queue = new Int32Array(px);
  let bestLabel = -1, bestSize = 0, closeSize = 0;
  for (let i = 0, id = 0; i < px; i++) {
    if (label[i] >= 0 || blurred[i] < edgeCut) continue;
    let end = 1, sx = 0, sy = 0, edge = false, middle = 0;
    queue[0] = i;
    label[i] = id;
    for (let j = 0; j < end; j++) {
      const p = queue[j];
      const x = p % n, y = (p / n) | 0;
      sx += x;
      sy += y;
      if (x <= 1 || y <= 1 || x >= n - 2 || y >= n - 2) edge = true;
      if (Math.hypot(x - n / 2, y - n / 2) < n * 0.1) middle++;
      if (x > 0 && label[p - 1] < 0 && blurred[p - 1] >= edgeCut) (label[p - 1] = id), (queue[end++] = p - 1);
      if (x < n - 1 && label[p + 1] < 0 && blurred[p + 1] >= edgeCut) (label[p + 1] = id), (queue[end++] = p + 1);
      if (y > 0 && label[p - n] < 0 && blurred[p - n] >= edgeCut) (label[p - n] = id), (queue[end++] = p - n);
      if (y < n - 1 && label[p + n] < 0 && blurred[p + n] >= edgeCut) (label[p + n] = id), (queue[end++] = p + n);
    }
    const mx = sx / end / n - 0.5, my = sy / end / n - 0.5;
    // Covers the middle of the view and runs off its edge (a lit room around
    // the screen runs off the edge too, but leaves the middle dark).
    if (edge && middle > Math.PI * (n * 0.1) ** 2 * 0.5) closeSize = Math.max(closeSize, end);
    if (!edge && end > bestSize && Math.hypot(mx, my) < 0.35) {
      bestSize = end;
      bestLabel = id;
    }
    id++;
  }
  // A big island in the middle that runs off the view: the phone is too close.
  if (closeSize > Math.max(bestSize, px * 0.15)) return { stable: false, reason: "close" };
  if (bestLabel < 0) return null;
  const xs = new Float32Array(px);
  const ys = new Float32Array(px);
  let count = 0;
  for (let i = 0; i < px; i++) {
    if (label[i] !== bestLabel) continue;
    xs[count] = i % n;
    ys[count++] = (i / n) | 0;
  }
  if (count < 200) return null;
  const { cx, cy, sil } = shape(xs, ys, count);
  const meanR = sil.reduce((p, q) => p + q, 0) / BINS;
  if (meanR < 9) return null; // too few pixels to read 24 cells
  const dist = new Float32Array(px);
  const bin = new Int16Array(px).fill(-1);
  for (let i = 0; i < px; i++) {
    if (lum[i] < cut) continue;
    const dx = (i % n) - cx, dy = ((i / n) | 0) - cy;
    bin[i] = Math.floor(((Math.atan2(dy, dx) / TAU) + 1) * BINS) % BINS;
    dist[i] = Math.hypot(dx, dy);
  }

  // Whiteness (how grey a colour is) and hue per angular bin.
  const white = new Float32Array(BINS);
  const wsum = new Float32Array(BINS);
  const rho = new Float32Array(px);
  for (let i = 0, o = 0; i < px; i++, o += 4) {
    const b = bin[i];
    if (b < 0) continue;
    rho[i] = dist[i] / Math.max(1, sil[b]);
    if (rho[i] < INNER[0] || rho[i] > OUTER[1]) continue;
    const r = Math.max(0, rgba[o] - bg), g = Math.max(0, rgba[o + 1] - bg), bl = Math.max(0, rgba[o + 2] - bg);
    const w = lum[i] - bg;
    white[b] += (w * Math.min(r, g, bl)) / Math.max(1, Math.max(r, g, bl));
    wsum[b] += w;
  }
  // Marker = the sector-wide window with the most white.
  let best = -1, bestAt = 0;
  const score = new Float32Array(BINS);
  for (let b = 0; b < BINS; b++) {
    let s = 0, w = 0;
    for (let k = 0; k < PER_SECTOR; k++) {
      const j = (b + k) % BINS;
      s += white[j];
      w += wsum[j];
    }
    score[b] = w ? s / w : 0;
    if (score[b] > best) {
      best = score[b];
      bestAt = b;
    }
  }
  // Refine to sub-bin precision with a parabola through the peak.
  const l = score[(bestAt + BINS - 1) % BINS], r = score[(bestAt + 1) % BINS];
  const den = l - 2 * best + r;
  const off = den < 0 ? (0.5 * (l - r)) / den : 0;
  const markerAngle = ((bestAt + off + PER_SECTOR / 2) / BINS) * TAU;

  // Mean hue per cell from the central part of each sector and ring.
  const hue = new Float32Array(SECTORS * RINGS);
  const hw = new Float32Array(SECTORS * RINGS);
  const whiteCell = new Float32Array(SECTORS);
  const whiteW = new Float32Array(SECTORS);
  for (let i = 0, o = 0; i < px; i++, o += 4) {
    if (bin[i] < 0) continue;
    const p = rho[i];
    const ring = p >= INNER[0] && p <= INNER[1] ? 0 : p >= OUTER[0] && p <= OUTER[1] ? 1 : -1;
    if (ring < 0) continue;
    const dx = (i % n) - cx, dy = ((i / n) | 0) - cy;
    let u = ((Math.atan2(dy, dx) - markerAngle) / TAU) * SECTORS;
    u = ((u % SECTORS) + SECTORS + 0.5) % SECTORS;
    const s = Math.floor(u);
    const fr = u - s;
    if (fr < 0.3 || fr > 0.7) continue; // cell centres only: edges are blended
    // Remove the background level (glare, sensor black) before comparing colours.
    const red = Math.max(0, rgba[o] - bg), green = Math.max(0, rgba[o + 1] - bg), blue = Math.max(0, rgba[o + 2] - bg);
    const w = lum[i] - bg;
    hue[s * RINGS + ring] += (w * (red - green)) / (red + green + 1);
    hw[s * RINGS + ring] += w;
    whiteCell[s] += (w * Math.min(red, green, blue)) / Math.max(1, Math.max(red, green, blue));
    whiteW[s] += w;
  }
  for (let c = 0; c < hue.length; c++) hue[c] = hw[c] > 0 ? hue[c] / hw[c] : NaN;

  // The marker must stand out from every other sector.
  const markerWhite = whiteCell[0] / Math.max(1, whiteW[0]);
  let otherWhite = 0;
  for (let s = 1; s < SECTORS; s++) otherWhite = Math.max(otherWhite, whiteCell[s] / Math.max(1, whiteW[s]));
  if (markerWhite < otherWhite + 0.08) return { stable: false, cx, cy, radius: meanR, reason: "marker" };

  // Two clusters of hue (cyan / violet): threshold halfway between them.
  const vals = [];
  for (let c = RINGS; c < hue.length; c++) if (!Number.isNaN(hue[c])) vals.push(hue[c]);
  if (vals.length < (SECTORS - 1) * RINGS - 4) return { stable: false, cx, cy, radius: meanR, reason: "cells" };
  let lo = Math.min(...vals), hi = Math.max(...vals);
  for (let it = 0; it < 8; it++) {
    const mid = (lo + hi) / 2;
    let a = 0, an = 0, b = 0, bn = 0;
    for (const v of vals) {
      if (v < mid) (a += v), an++;
      else (b += v), bn++;
    }
    if (!an || !bn) break;
    lo = a / an;
    hi = b / bn;
  }
  const spread = hi - lo;
  if (spread < 0.15) return { stable: false, cx, cy, radius: meanR, reason: "contrast" };
  const mid = (lo + hi) / 2;
  const soft = (c) => (Number.isNaN(hue[c]) ? 0 : Math.max(-1, Math.min(1, (hue[c] - mid) / (spread / 2))));

  // Index: 3 bits and their parity in the cells right after the marker.
  let confidence = 1;
  const ib = [];
  for (let c = 0; c < INDEX_CELLS; c++) {
    const v = soft(RINGS + c);
    ib.push(v > 0 ? 1 : 0);
    confidence = Math.min(confidence, Math.abs(v));
  }
  if ((ib[0] ^ ib[1] ^ ib[2]) !== ib[3]) return { stable: false, cx, cy, radius: meanR, reason: "fade" };
  const symbol = (ib[0] << 2) | (ib[1] << 1) | ib[2];
  const data = new Float32Array(DATA_BITS);
  for (let k = 0; k < DATA_BITS; k++) {
    const v = soft(DATA_FIRST * RINGS + k);
    data[k] = v;
  }
  // Data cells weigh themselves by |soft|; only the index decides whether
  // the frame sits inside a colour change.
  if (symbol >= SYMBOLS || confidence < 0.45) return { stable: false, cx, cy, radius: meanR, reason: "fade" };
  return { stable: true, symbol, soft: data, confidence, cx, cy, radius: meanR, marker: markerAngle };
}

export class NovaReader {
  constructor() {
    this.reset();
  }

  reset() {
    this.acc = Array.from({ length: SYMBOLS }, () => new Float32Array(DATA_BITS));
    this.seen = new Uint16Array(SYMBOLS);
    this.pending = null;
  }

  /** Symbols seen so far, 0..1. */
  get progress() {
    return this.seen.reduce((p, s) => p + (s > 0 ? 1 : 0), 0) / SYMBOLS;
  }

  /** Feed one RGBA frame; returns {view, token} where token is set once decoded. */
  push(rgba, n) {
    const view = analyze(rgba, n);
    if (!view || !view.stable) {
      this.pending = null;
      return { view, token: null };
    }
    // Only trust a symbol index that two frames in a row agree on, so a
    // misread index cannot file a frame's bits under the wrong symbol.
    const prev = this.pending;
    this.pending = view;
    if (!prev || prev.symbol !== view.symbol) return { view, token: null };
    const a = this.acc[view.symbol];
    for (let k = 0; k < DATA_BITS; k++) a[k] = a[k] * DECAY + view.soft[k] * view.confidence;
    this.seen[view.symbol]++;
    if (this.seen.some((s) => s === 0)) return { view, token: null };
    const flat = new Uint8Array(SYMBOLS * DATA_BITS);
    this.acc.forEach((row, s) => row.forEach((v, k) => (flat[s * DATA_BITS + k] = v > 0 ? 1 : 0)));
    const token = decodeBits(flat);
    if (token) this.reset();
    return { view, token };
  }
}
