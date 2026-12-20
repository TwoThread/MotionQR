// Nova reader: reads the ring code from a single camera frame, the way
// fiducial markers (AprilTag, CCTag) and Spotify / App Clip codes are read:
//   1. find the code: the largest bright island that does not touch the
//      edge of the view (its outer edge is the finder ring);
//   2. fit an ellipse to that outer edge, which absorbs distance, tilt and
//      perspective (to first order);
//   3. refine the scale from the radial brightness profile (finder peak);
//   4. find the notch in the finder ring: that gives the rotation;
//   5. sample every arc and threshold each ring by its own brightness;
//   6. Reed-Solomon decode. Frames that fail alone are pooled (aligned to
//      the notch, so the code may keep turning) and decoded together.

import { ARC_FILL, BITS, SPIN, DATA_R, DATA_RINGS, DATA_W, FINDER_W, NOTCH, SEGMENTS, decodeBits, segmentAngle } from "./codec.js";

const TAU = 2 * Math.PI;
const EDGE_BINS = 180;
const DECAY = 0.6;
const LIVE_SPAN = 450; // ms of watched turning needed before a token is accepted
const LIVE_LOST = 600; // ms without the code before the watch starts over

function solve5(M, v) {
  // Gaussian elimination with partial pivoting on a 5x5 system.
  const n = 5;
  const A = M.map((row, i) => [...row, v[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) return null;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k];
    }
  }
  return A.map((row, i) => row[n] / row[i]);
}

/** Least-squares ellipse through points (relative to an origin). Returns {x0, y0, a, b, u: [ux, uy], v: [vx, vy]} or null. */
function fitEllipse(px, py, use, scale) {
  const M = Array.from({ length: 5 }, () => new Float64Array(5));
  const rhs = new Float64Array(5);
  let used = 0;
  for (let i = 0; i < px.length; i++) {
    if (!use[i]) continue;
    const x = px[i] / scale, y = py[i] / scale;
    const f = [x * x, x * y, y * y, x, y];
    for (let r = 0; r < 5; r++) {
      rhs[r] += f[r];
      for (let c = 0; c < 5; c++) M[r][c] += f[r] * f[c];
    }
    used++;
  }
  if (used < 12) return null;
  const s = solve5(M.map((r) => Array.from(r)), Array.from(rhs));
  if (!s) return null;
  const [A, B, C, D, E] = s;
  const det = 4 * A * C - B * B;
  if (det <= 0) return null; // not an ellipse
  const x0 = (B * E - 2 * C * D) / det;
  const y0 = (B * D - 2 * A * E) / det;
  const K = 1 - (A * x0 * x0 + B * x0 * y0 + C * y0 * y0 + D * x0 + E * y0);
  if (K <= 0) return null;
  // Quadratic form [[A, B/2], [B/2, C]] / K: eigenvalues give the axes.
  const p = A / K, q = B / 2 / K, r = C / K;
  const tr = p + r, dd = Math.sqrt(((p - r) / 2) ** 2 + q * q);
  const l1 = tr / 2 + dd, l2 = tr / 2 - dd;
  if (l1 <= 0 || l2 <= 0) return null;
  let u = Math.abs(q) > 1e-12 ? [q, l1 - p] : p >= r ? [1, 0] : [0, 1];
  const un = Math.hypot(u[0], u[1]);
  u = [u[0] / un, u[1] / un];
  const v = [-u[1], u[0]]; // keeps the frame right-handed: no mirror image
  return { x0: x0 * scale, y0: y0 * scale, a: scale / Math.sqrt(l1), b: scale / Math.sqrt(l2), u, v };
}

/** Pixel position of code-frame polar coordinates (radius in finder radii). */
const at = (e, ang, rad) => {
  const c = Math.cos(ang) * e.a * rad, s = Math.sin(ang) * e.b * rad;
  return [e.cx + e.u[0] * c + e.v[0] * s, e.cy + e.u[1] * c + e.v[1] * s];
};

function bilinear(img, n, x, y) {
  if (x < 0 || y < 0 || x >= n - 1 || y >= n - 1) return 0;
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * n + x0;
  return (img[i] * (1 - fx) + img[i + 1] * fx) * (1 - fy) + (img[i + n] * (1 - fx) + img[i + n + 1] * fx) * fy;
}

/**
 * Measure one RGBA frame (n x n). Returns null when no code is in view,
 * {reason} when one is seen but cannot be read, or {soft, ellipse...}.
 */
export function analyze(rgba, n) {
  const px = n * n;
  const lum = new Uint8Array(px);
  const hist = new Uint32Array(256);
  for (let i = 0, o = 0; i < px; i++, o += 4) {
    const m = Math.max(rgba[o], rgba[o + 1], rgba[o + 2]);
    lum[i] = m;
    hist[m]++;
  }
  const pct = (q) => {
    for (let v = 0, c = 0; v < 256; v++) if ((c += hist[v]) >= px * q) return v;
    return 255;
  };
  const bg = pct(0.05), peak = pct(0.997);
  if (peak < bg + 40) return null;

  // 5x5 box blur (two separable passes) so the dots of a ring join into one shape.
  const tmp = new Float32Array(px);
  const blur = new Float32Array(px);
  for (let y = 0; y < n; y++) {
    for (let x = 2; x < n - 2; x++) {
      const i = y * n + x;
      tmp[i] = (lum[i - 2] + lum[i - 1] + lum[i] + lum[i + 1] + lum[i + 2]) / 5;
    }
  }
  for (let y = 2; y < n - 2; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      blur[i] = (tmp[i - 2 * n] + tmp[i - n] + tmp[i] + tmp[i + n] + tmp[i + 2 * n]) / 5;
    }
  }
  const cut = bg + Math.max(10, (peak - bg) * 0.12);

  // Islands: keep the one with the widest extent that does not touch the edge.
  const label = new Int32Array(px).fill(-1);
  const queue = new Int32Array(px);
  let best = -1, bestSpan = 0, closeSpan = 0;
  for (let i = 0, id = 0; i < px; i++) {
    if (label[i] >= 0 || blur[i] < cut) continue;
    let end = 1, x0 = n, x1 = 0, y0 = n, y1 = 0, edge = false;
    queue[0] = i;
    label[i] = id;
    for (let j = 0; j < end; j++) {
      const p = queue[j];
      const x = p % n, y = (p / n) | 0;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x <= 2 || y <= 2 || x >= n - 3 || y >= n - 3) edge = true;
      for (const q of [p - 1, p + 1, p - n, p + n]) {
        if (q >= 0 && q < px && label[q] < 0 && blur[q] >= cut) {
          label[q] = id;
          queue[end++] = q;
        }
      }
    }
    const span = Math.min(x1 - x0, y1 - y0);
    const mid = Math.hypot((x0 + x1) / 2 - n / 2, (y0 + y1) / 2 - n / 2) < n * 0.3;
    if (edge && mid) closeSpan = Math.max(closeSpan, span);
    else if (!edge && span > bestSpan) {
      bestSpan = span;
      best = id;
    }
    id++;
  }
  // No whole code in view, but something big runs off the edge: too close.
  // (A lit room around the screen also runs off the edge, so this only
  // applies when no complete code was found.)
  if (best < 0 || bestSpan < 24) {
    if (closeSpan > n * 0.5) return { reason: "close" };
    return bestSpan > 0 ? { reason: "small" } : null;
  }

  // Outer edge of that island: the farthest pixel in each direction.
  let sx = 0, sy = 0, cnt = 0;
  for (let i = 0; i < px; i++) if (label[i] === best) (sx += i % n), (sy += (i / n) | 0), cnt++;
  const ox = sx / cnt, oy = sy / cnt;
  const far = new Float32Array(EDGE_BINS);
  const ex = new Float32Array(EDGE_BINS), ey = new Float32Array(EDGE_BINS);
  for (let i = 0; i < px; i++) {
    if (label[i] !== best) continue;
    const dx = (i % n) - ox, dy = ((i / n) | 0) - oy;
    const b = Math.floor((Math.atan2(dy, dx) / TAU + 1) * EDGE_BINS) % EDGE_BINS;
    const d = dx * dx + dy * dy;
    if (d > far[b]) (far[b] = d), (ex[b] = dx), (ey[b] = dy);
  }
  // Fit, drop points off the ellipse (the notch, stray arcs), fit again.
  const use = Uint8Array.from(far, (d) => (d > 0 ? 1 : 0));
  let e = null;
  for (let pass = 0; pass < 3; pass++) {
    e = fitEllipse(ex, ey, use, Math.sqrt(Math.max(...far)));
    if (!e) return { reason: "shape" };
    for (let b = 0; b < EDGE_BINS; b++) {
      if (!far[b]) continue;
      const dx = ex[b] - e.x0, dy = ey[b] - e.y0;
      const c = (dx * e.u[0] + dy * e.u[1]) / e.a, s = (dx * e.v[0] + dy * e.v[1]) / e.b;
      use[b] = Math.abs(Math.hypot(c, s) - 1) < (pass === 0 ? 0.12 : 0.05) ? 1 : 0;
    }
  }
  e.cx = ox + e.x0;
  e.cy = oy + e.y0;
  if (e.b < 10 || e.a / e.b > 3) return { reason: "shape" };

  // The fit follows the finder ring's outer edge (blurred). Find the ring's
  // centre line from the radial brightness profile and rescale to it.
  const prof = [];
  for (let k = 0; k <= 40; k++) {
    const rad = 0.85 + k * 0.0075;
    let sum = 0;
    for (let t = 0; t < 90; t++) sum += bilinear(lum, n, ...at(e, (t / 90) * TAU, rad));
    prof.push([rad, sum]);
  }
  let peakAt = prof[0];
  for (const p of prof) if (p[1] > peakAt[1]) peakAt = p;
  e.a *= peakAt[0];
  e.b *= peakAt[0];

  // Notch: the darkest notch-wide window along the finder ring.
  const STEPS = 720;
  const ringLum = new Float32Array(STEPS);
  for (let t = 0; t < STEPS; t++) {
    const ang = (t / STEPS) * TAU;
    ringLum[t] = (bilinear(lum, n, ...at(e, ang, 1)) + bilinear(lum, n, ...at(e, ang, 1 - FINDER_W / 3)) + bilinear(lum, n, ...at(e, ang, 1 + FINDER_W / 3))) / 3;
  }
  const win = Math.max(1, Math.round((NOTCH / TAU) * STEPS * 0.7));
  let low = Infinity, lowAt = 0, mean = 0;
  for (let t = 0; t < STEPS; t++) mean += ringLum[t] / STEPS;
  for (let t = 0; t < STEPS; t++) {
    let s = 0;
    for (let k = -win; k <= win; k++) s += ringLum[(t + k + STEPS) % STEPS];
    if (s < low) (low = s), (lowAt = t);
  }
  if (low / (2 * win + 1) > mean * 0.6) return { reason: "notch", cx: e.cx, cy: e.cy, radius: (e.a + e.b) / 2 };
  const notch = (lowAt / STEPS) * TAU;

  // Arcs: average brightness over the middle of each arc. The notch is only
  // known to a degree or two and perspective bends angles a little, so try
  // small offsets and keep the one where lit and dark arcs separate best.
  const seg = TAU / SEGMENTS;
  const sample = (offset) => {
    const v = new Float32Array(BITS);
    for (let k = 0; k < DATA_RINGS; k++) {
      for (let j = 0; j < SEGMENTS; j++) {
        const mid = notch + offset + segmentAngle(j);
        let sum = 0, m = 0;
        for (const da of [-0.3, -0.15, 0, 0.15, 0.3]) {
          for (const dr of [-0.25, 0, 0.25]) {
            sum += bilinear(lum, n, ...at(e, mid + da * seg * ARC_FILL, DATA_R[k] + dr * DATA_W));
            m++;
          }
        }
        v[k * SEGMENTS + j] = sum / m;
      }
    }
    return v;
  };
  let vals = null, bestScore = -1;
  for (const deg of [0, -1.5, 1.5, -3, 3]) {
    const v = sample((deg * Math.PI) / 180);
    let mean = 0, varc = 0;
    for (const x of v) mean += x / BITS;
    for (const x of v) varc += (x - mean) ** 2;
    if (varc > bestScore) (bestScore = varc), (vals = v);
  }
  // Threshold each ring halfway between its lit and dark arcs.
  const soft = new Float32Array(BITS);
  for (let k = 0; k < DATA_RINGS; k++) {
    const ring = Array.from(vals.subarray(k * SEGMENTS, (k + 1) * SEGMENTS));
    let lo = Math.min(...ring), hi = Math.max(...ring);
    for (let it = 0; it < 8; it++) {
      const mid = (lo + hi) / 2;
      let a = 0, an = 0, b = 0, bn = 0;
      for (const v of ring) v < mid ? ((a += v), an++) : ((b += v), bn++);
      if (!an || !bn) break;
      lo = a / an;
      hi = b / bn;
    }
    if (hi - lo < 12) return { reason: "contrast", cx: e.cx, cy: e.cy, radius: (e.a + e.b) / 2 };
    const mid = (lo + hi) / 2;
    for (let j = 0; j < SEGMENTS; j++) soft[k * SEGMENTS + j] = Math.max(-1, Math.min(1, (ring[j] - mid) / ((hi - lo) / 2)));
  }
  const [nx, ny] = at(e, notch, 1);
  return { soft, cx: e.cx, cy: e.cy, radius: (e.a + e.b) / 2, ellipse: e, marker: Math.atan2(ny - e.cy, nx - e.cx) };
}

export class NovaReader {
  constructor() {
    this.reset();
    this.track = []; // [time ms, unwrapped notch angle]
    this.lastSeen = -Infinity;
  }

  reset() {
    this.acc = new Float32Array(BITS);
    this.frames = 0;
    this.token = null;
  }

  /** 0..1 for a progress bar: decoding, then watching the code turn. */
  get progress() {
    const span = this.track.length ? this.track.at(-1)[0] - this.track[0][0] : 0;
    return Math.min(1, (this.token ? 0.5 : Math.min(0.5, this.frames / 6)) + 0.5 * Math.min(1, span / LIVE_SPAN));
  }

  /**
   * Is the code turning the way a live display turns it? A photo, a
   * screenshot or a frozen screen does not turn at all; the rate is fitted
   * over the watched window so hand shake does not count.
   */
  live() {
    let tr = this.track;
    if (tr.length < 4 || tr.at(-1)[0] - tr[0][0] < LIVE_SPAN) return null;
    const fit = (pts) => {
      const n = pts.length;
      let st = 0, sa = 0, stt = 0, sta = 0;
      for (const [t, a] of pts) (st += t), (sa += a), (stt += t * t), (sta += t * a);
      const slope = (n * sta - st * sa) / (n * stt - st * st);
      return [slope, (sa - slope * st) / n];
    };
    // Fit, drop frames that disagree (a misread notch), fit again.
    let [slope, icept] = fit(tr);
    const kept = tr.filter(([t, a]) => Math.abs(a - (slope * t + icept)) < 0.12);
    if (kept.length >= 4 && kept.length < tr.length) [slope, icept] = fit(kept);
    const rate = slope * 1000; // rad/s
    return rate > SPIN * 0.45 && rate < SPIN * 2.2;
  }

  /** Feed one RGBA frame taken at `now` (ms); returns {view, token, waiting}. */
  push(rgba, n, now = performance.now()) {
    const view = analyze(rgba, n);
    if (!view || view.marker === undefined) {
      if (now - this.lastSeen > LIVE_LOST) this.track = [];
      return { view, token: null };
    }
    if (now - this.lastSeen > LIVE_LOST) this.track = [];
    this.lastSeen = now;
    // Follow the notch, unwrapping its angle from frame to frame.
    let ang = view.marker;
    if (this.track.length) {
      const prev = this.track.at(-1)[1];
      ang = prev + ((((ang - prev) % TAU) + 3 * Math.PI) % TAU) - Math.PI;
    }
    this.track.push([now, ang]);
    while (this.track.length && now - this.track[0][0] > 1500) this.track.shift();
    view.stable = true;

    if (!this.token) {
      // This frame alone, then pooled with the frames before it.
      let token = decodeBits(Array.from(view.soft, (v) => (v > 0 ? 1 : 0)));
      for (let k = 0; k < BITS; k++) this.acc[k] = this.acc[k] * DECAY + view.soft[k];
      this.frames++;
      if (!token) token = decodeBits(Array.from(this.acc, (v) => (v > 0 ? 1 : 0)));
      this.token = token;
    }
    if (!this.token) return { view, token: null };
    const live = this.live();
    if (live === null) return { view, token: null, waiting: "turning" };
    if (!live) return { view, token: null, waiting: "still" };
    const token = this.token;
    this.reset();
    this.track = [];
    return { view, token };
  }
}
