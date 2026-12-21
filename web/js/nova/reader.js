// Nova reader: finds the particle cloud in a camera frame, measures how much
// "ink" each part of it has, follows the cloud as it turns, and averages
// the frames in the cloud's own frame of reference until the bits decode.
//
//  1. Ink: blue-ness, b - (r + g) / 2. The cloud is blue on white (or on
//     black); paper, walls, skin and screens' white are not, so the cloud
//     stands out even in a busy room, and exposure only scales it.
//  2. Outline: blur the ink, keep the connected region around its peak, fill
//     its holes, and take the region's moments. A disc seen at an angle is
//     an ellipse, and the moments give its centre, size and tilt directly.
//  3. Profile: sample the ink around each of the 3 data rings (BINS angles).
//  4. Turning: correlate the profile with the running average to find how
//     far the cloud has turned since the first frame, and add the frame to
//     the average at that angle. The particles twinkle frame to frame, but
//     the clumps that carry the bits stay, so they build up in the average.
//  5. Decode: the cell grid is not marked, so try the grid offsets and the
//     16 rotations it allows; Reed-Solomon tells which one is right.
//  6. Liveness: the cloud must have turned at the display's rate over the
//     frames watched. A photo or a screenshot does not turn and is refused.

import { BINS, BITS, RINGS, SPIN, SYMMETRY, decodeBits } from "./codec.js";

const EDGE = 1.05; // where the outline (30% of the peak ink) falls, in cloud radii
const CUT = 0.3;
// The profile is sampled on a fine radial grid (cloud radii) rather than at
// the rings' expected radii: through a real camera (blur, bloom, exposure)
// the outline found at 30% of the peak can sit 10-40% off (phone scans
// read the rings about a third too far in), and a ring read
// at the wrong radius mixes with its neighbour. The decoder tries a range
// of scales on the averaged grid instead.
export const GRID = Array.from({ length: 29 }, (_, i) => 0.1 + i * 0.04); // 0.10 .. 1.22
const SCALES = [0.72, 0.78, 0.84, 0.9, 0.95, 1, 1.05, 1.1, 1.16, 1.22, 1.29, 1.36, 1.44];
const TRY_SCALES = 3; // best-splitting scales given the full decode
const SHIFT = 8; // bins the cloud may turn between frames
const CHASE = 5; // least certain cells to try flipping when the bits do not decode
const LIVE_SPAN = 330; // ms of watching before a token counts
const LIVE_LOST = 600; // ms without the cloud before starting over
const WINDOW = 1500; // ms of turning history kept
const BIN_RAD = (2 * Math.PI) / BINS;

/** Separable box blur with radius r (edges clamped). */
function boxBlur(src, n, r, out = new Float32Array(src.length)) {
  const tmp = new Float32Array(src.length);
  const k = 1 / (2 * r + 1);
  for (let y = 0; y < n; y++) {
    const row = y * n;
    let s = 0;
    for (let i = -r - 1; i < r; i++) s += src[row + Math.min(n - 1, Math.max(0, i))];
    for (let x = 0; x < n; x++) {
      s += src[row + Math.min(n - 1, x + r)] - src[row + Math.max(0, x - r - 1)];
      tmp[row + x] = s * k;
    }
  }
  for (let x = 0; x < n; x++) {
    let s = 0;
    for (let i = -r - 1; i < r; i++) s += tmp[Math.min(n - 1, Math.max(0, i)) * n + x];
    for (let y = 0; y < n; y++) {
      s += tmp[Math.min(n - 1, y + r) * n + x] - tmp[Math.max(0, y - r - 1) * n + x];
      out[y * n + x] = s * k;
    }
  }
  return out;
}

function percentiles(a, ps) {
  const sample = new Float32Array(Math.ceil(a.length / 7));
  for (let i = 0, k = 0; i < a.length; i += 7) sample[k++] = a[i];
  sample.sort();
  return ps.map((p) => sample[Math.min(sample.length - 1, Math.floor(p * sample.length))]);
}

let STACK = new Int32Array(0);

/**
 * Flood fill (4-connected) from `seeds` over pixels where `ok(i)` holds,
 * writing `id` into `labels`. Calls `visit(i)` for every pixel filled.
 */
function fill(n, labels, id, seeds, ok, visit) {
  if (STACK.length < n * n) STACK = new Int32Array(n * n);
  const stack = STACK;
  let top = 0;
  for (const s of seeds) if (!labels[s] && ok(s)) (labels[s] = id), (stack[top++] = s);
  const last = n * n - n;
  while (top) {
    const i = stack[--top];
    if (visit) visit(i);
    const x = i % n;
    if (i >= n && !labels[i - n] && ok(i - n)) (labels[i - n] = id), (stack[top++] = i - n);
    if (i < last && !labels[i + n] && ok(i + n)) (labels[i + n] = id), (stack[top++] = i + n);
    if (x > 0 && !labels[i - 1] && ok(i - 1)) (labels[i - 1] = id), (stack[top++] = i - 1);
    if (x < n - 1 && !labels[i + 1] && ok(i + 1)) (labels[i + 1] = id), (stack[top++] = i + 1);
  }
}

function flood(n, seeds, ok) {
  const mask = new Uint8Array(n * n);
  fill(n, mask, 1, seeds, ok);
  return mask;
}

/**
 * Find the cloud in one RGBA frame (n x n). Returns null when there is no
 * cloud, {reason} when it cannot be read yet, or {profile, cx, cy, radius}.
 * profile holds RINGS.length rows of BINS ink samples, in screen angles.
 */
export function analyze(rgba, n) {
  // White balance on the screen's white (the brightest, nearly grey
  // pixels), so a warm or cool cast does not tint the whole screen blue or
  // yellow. A dark-themed cloud's brightest pixels are blue, and are left be.
  const lum = [];
  for (let p = 0; p < rgba.length; p += 4 * 13) lum.push(Math.min(rgba[p], rgba[p + 1], rgba[p + 2]));
  lum.sort((a, b) => a - b);
  const bright = lum[Math.floor(lum.length * 0.98)];
  const white = [0, 0, 0];
  let wn = 0;
  for (let p = 0; p < rgba.length; p += 4 * 3) {
    if (Math.min(rgba[p], rgba[p + 1], rgba[p + 2]) >= bright) (white[0] += rgba[p]), (white[1] += rgba[p + 1]), (white[2] += rgba[p + 2]), wn++;
  }
  let gr = 1, gg = 1, gb = 1;
  if (wn && bright > 60 && Math.max(...white) < 1.6 * Math.min(...white)) [gr, gg, gb] = white.map((w) => Math.max(...white) / Math.max(1, w));
  const ink = new Float32Array(n * n);
  for (let i = 0, p = 0; i < ink.length; i++, p += 4) ink[i] = gb * rgba[p + 2] - (gr * rgba[p] + gg * rgba[p + 1]) / 2;
  const soft = boxBlur(ink, n, Math.max(2, Math.round(n / 80)));
  // Bright-region candidates: the screen's white (and black, for the dark
  // theme) has no blue-ness, so anything clearly above zero is ink. Pick the
  // largest region that does not run off the frame (a blue wall or window
  // usually does), then set the outline's cut from that region's own ink.
  const [top] = percentiles(soft, [0.995]);
  if (top < 5) return null;
  const FLOOR = Math.max(3, 0.15 * top);
  const label = new Int32Array(n * n);
  let best = null;
  const above = (k) => soft[k] > FLOOR;
  for (let i = 0, id = 0; i < n * n; i++) {
    if (label[i] || soft[i] <= FLOOR) continue;
    id++;
    let area = 0, edge = 0, top = i;
    fill(n, label, id, [i], above, (j) => {
      area++;
      const x = j % n;
      if (x === 0 || x === n - 1 || j < n || j >= n * (n - 1)) edge++;
      if (soft[j] > soft[top]) top = j;
    });
    const score = area * (edge > Math.sqrt(area) * 0.6 ? 0.15 : 1);
    if (!best || score > best.score) best = { score, id, top };
  }
  if (!best) return null;
  const picked = [];
  for (let i = 0; i < n * n; i += 5) if (label[i] === best.id) picked.push(soft[i]);
  const inside = Float32Array.from(picked).sort();
  const peak = inside[Math.floor(inside.length * 0.97)];
  if (peak < 5) return null;
  const bg = 0;
  const cut = CUT * peak;
  const seed = best.top;
  const blob = flood(n, [seed], (i) => soft[i] > cut);
  // Fill holes: everything not reachable from the border outside the blob.
  const border = [];
  for (let i = 0; i < n; i++) border.push(i, (n - 1) * n + i, i * n, i * n + n - 1);
  const outside = flood(n, border, (i) => !blob[i]);
  let m = 0, sx = 0, sy = 0, edge = 0;
  for (let i = 0; i < n * n; i++) {
    if (outside[i]) continue;
    const x = i % n, y = (i - x) / n;
    m++;
    sx += x;
    sy += y;
    if (x === 0 || y === 0 || x === n - 1 || y === n - 1) edge++;
  }
  if (m < 40) return null;
  const cx = sx / m, cy = sy / m;
  const roughR = Math.sqrt(m / Math.PI) / EDGE;
  if (edge > n * 0.15) return { reason: "close", cx, cy, radius: roughR };
  if (roughR < n * 0.07) return { reason: "small", cx, cy, radius: roughR };
  let sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < n * n; i++) {
    if (outside[i]) continue;
    const x = i % n - cx, y = (i - (i % n)) / n - cy;
    sxx += x * x;
    sxy += x * y;
    syy += y * y;
  }
  sxx /= m;
  sxy /= m;
  syy /= m;
  // Square root of the covariance: maps the unit circle onto the outline
  // (a uniform disc of radius a has variance a^2 / 4 along each axis).
  const tr = sxx + syy, det = sxx * syy - sxy * sxy;
  const l1 = tr / 2 + Math.sqrt(Math.max(0, (tr * tr) / 4 - det)), l2 = tr / 2 - Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  if (l2 <= 0 || l2 / l1 < 0.2) return { reason: "shape", cx, cy, radius: roughR };
  const sq = Math.sqrt(det);
  const st = Math.sqrt(tr + 2 * sq);
  const k = 2 / EDGE / st;
  const M = [(sxx + sq) * k, sxy * k, sxy * k, (syy + sq) * k]; // cloud units -> pixels
  const radius = Math.sqrt(M[0] * M[3] - M[1] * M[2]);

  // Read the cells from brightness, not blue-ness. Filmed close up, a
  // screen's red, green and blue sub-pixels beat against the camera's own
  // pixels (moire) and paint colour bands across the cloud; the bands of the
  // three colours are a third of a period apart, so they mostly cancel in
  // the brightness while they swing the blue-ness. Blue-ness still finds
  // the cloud above; here only its sign picks dark-on-light or light-on-dark.
  const light = new Float32Array(n * n);
  for (let i = 0, p = 0; i < light.length; i++, p += 4) light[i] = (gr * rgba[p] + gg * rgba[p + 1] + gb * rgba[p + 2]) / 3;
  let sl = 0, si = 0, sll = 0, sil = 0, cnt = 0;
  for (let i = 0; i < n * n; i += 3) {
    if (outside[i]) continue;
    sl += light[i];
    si += ink[i];
    sll += light[i] * light[i];
    sil += ink[i] * light[i];
    cnt++;
  }
  const cov = sil / cnt - (si / cnt) * (sl / cnt);
  const polarity = cov < 0 ? -1 : 1; // light theme: more ink = darker
  for (let i = 0; i < light.length; i++) light[i] *= polarity;
  const fine = boxBlur(light, n, Math.max(1, Math.round(radius * 0.03)));
  const at = (x, y) => {
    const x0 = Math.floor(x), y0 = Math.floor(y);
    if (x0 < 0 || y0 < 0 || x0 >= n - 1 || y0 >= n - 1) return bg;
    const fx = x - x0, fy = y - y0, i = y0 * n + x0;
    return (fine[i] * (1 - fx) + fine[i + 1] * fx) * (1 - fy) + (fine[i + n] * (1 - fx) + fine[i + n + 1] * fx) * fy;
  };
  const profile = GRID.map((r) => {
    const row = new Float32Array(BINS);
    for (let b = 0; b < BINS; b++) {
      const a = (b + 0.5) * BIN_RAD, c = Math.cos(a), s = Math.sin(a);
      row[b] = at(cx + (M[0] * c + M[1] * s) * r, cy + (M[2] * c + M[3] * s) * r);
    }
    return row;
  });
  // Take out a straight colour/brightness slope across the screen. Close up,
  // a screen's colour shifts from one side to the other (viewing angle) and
  // the phone's lens shading adds its own; that slope tips every ring's
  // threshold to one side and the cells there all read the same. Fit
  // ink = ring mean + b*dx + c*dy over the code rings and remove b, c.
  const dir = new Float32Array(BINS * 2);
  for (let b = 0; b < BINS; b++) {
    const a = (b + 0.5) * BIN_RAD;
    dir[2 * b] = M[0] * Math.cos(a) + M[1] * Math.sin(a);
    dir[2 * b + 1] = M[2] * Math.cos(a) + M[3] * Math.sin(a);
  }
  let pxx = 0, pxy = 0, pyy = 0, pxv = 0, pyv = 0;
  for (let i = 0; i < GRID.length; i++) {
    if (GRID[i] < RINGS[0].r0 || GRID[i] > RINGS[RINGS.length - 1].r1) continue;
    const row = profile[i], r = GRID[i];
    let mean = 0;
    for (const v of row) mean += v / BINS;
    for (let b = 0; b < BINS; b++) {
      const dx = dir[2 * b] * r, dy = dir[2 * b + 1] * r, v = row[b] - mean;
      pxx += dx * dx;
      pxy += dx * dy;
      pyy += dy * dy;
      pxv += dx * v;
      pyv += dy * v;
    }
  }
  const det2 = pxx * pyy - pxy * pxy;
  if (det2 > 0) {
    const sb = (pxv * pyy - pyv * pxy) / det2, sc = (pyv * pxx - pxv * pxy) / det2;
    for (let i = 0; i < GRID.length; i++) {
      const row = profile[i], r = GRID[i];
      for (let b = 0; b < BINS; b++) row[b] -= (sb * dir[2 * b] + sc * dir[2 * b + 1]) * r;
    }
  }
  // Normalise each circle (exposure and the fall-off towards the rim cancel).
  let spread = 0, counted = 0;
  for (let i = 0; i < profile.length; i++) {
    const row = profile[i];
    let mean = 0, sd = 0;
    for (const v of row) mean += v / BINS;
    for (const v of row) sd += (v - mean) ** 2;
    sd = Math.sqrt(sd / BINS);
    if (GRID[i] >= RINGS[0].r0 && GRID[i] <= RINGS[RINGS.length - 1].r1) (spread += sd), counted++;
    for (let b = 0; b < BINS; b++) row[b] = sd > 0 ? (row[b] - mean) / sd : 0;
  }
  spread /= Math.max(1, counted);
  if (spread < 0.04 * (peak - bg)) return { reason: "contrast", cx, cy, radius };
  return { profile, cx, cy, radius, peak, wb: [gr, gg, gb], bright, axis: Math.sqrt(l2 / l1) };
}

/**
 * Compact copy of an averaged profile for diagnostics: each ring cut to 96
 * angular steps and each value (z-score) to one base-36 digit. It holds only
 * the code's own ink pattern, nothing else from the camera.
 */
export function profileSummary(rows) {
  if (!rows) return null;
  return rows.map((row) => {
    let out = "";
    for (let i = 0; i < 96; i++) {
      let v = 0;
      for (let b = 0; b < BINS / 96; b++) v += row[(i * BINS) / 96 + b];
      v /= BINS / 96;
      out += Math.max(0, Math.min(35, Math.round(((v + 2.5) / 5) * 35))).toString(36);
    }
    return out;
  });
}

/** Value of a circular row at a fractional bin. */
function lerpRow(row, x) {
  const f = Math.floor(x), t = x - f;
  const a = ((f % BINS) + BINS) % BINS;
  return row[a] * (1 - t) + row[(a + 1) % BINS] * t;
}

/**
 * Ring rows read from the radial grid with the rings scaled by `scale`
 * (each ring: the grid circles in its middle 70%, averaged and normalised).
 */
export function ringsAt(grid, scale = 1) {
  return RINGS.map(({ r0, r1 }) => {
    const lo = scale * (r0 + 0.15 * (r1 - r0)), hi = scale * (r1 - 0.15 * (r1 - r0));
    const row = new Float32Array(BINS);
    let used = 0;
    for (let i = 0; i < GRID.length; i++) {
      if (GRID[i] < lo || GRID[i] > hi) continue;
      for (let b = 0; b < BINS; b++) row[b] += grid[i][b];
      used++;
    }
    if (!used) {
      // Ring narrower than the grid step: take the nearest circle.
      const mid = (lo + hi) / 2;
      let i = 0;
      for (let j = 1; j < GRID.length; j++) if (Math.abs(GRID[j] - mid) < Math.abs(GRID[i] - mid)) i = j;
      row.set(grid[i]);
    }
    let mean = 0, sd = 0;
    for (const v of row) mean += v / BINS;
    for (const v of row) sd += (v - mean) ** 2;
    sd = Math.sqrt(sd / BINS) || 1;
    for (let b = 0; b < BINS; b++) row[b] = (row[b] - mean) / sd;
    return row;
  });
}

/**
 * Rank the ring scales on an averaged radial grid by how cleanly their
 * cells split into dense and sparse (coarse offset search: cheap).
 */
export function rankScales(grid) {
  return SCALES.map((scale) => ({ scale, score: splitRings(ringsAt(grid, scale), 2).score }))
    .sort((a, b) => b.score - a.score)
    .map((t) => t.scale);
}

/**
 * Decode an averaged radial grid at the best few ring scales (from
 * rankScales). Only the best scale gets Chase decoding. Returns
 * {token, errors, scale, rings}; token is null when nothing decodes.
 */
export function decodeGrid(grid, ranked = rankScales(grid)) {
  let first = null;
  for (const [i, scale] of ranked.slice(0, TRY_SCALES).entries()) {
    const rings = ringsAt(grid, scale);
    const got = decodeSplit(splitRings(rings), i === 0 ? CHASE : 0);
    if (!first) first = { scale, rings };
    if (got) return { ...got, scale, rings };
  }
  return { token: null, errors: null, ...first };
}

/** Try every grid offset and rotation on an averaged 3-ring profile; returns {token, errors} or null. */
export function decodeProfile(rows) {
  return decodeSplit(splitRings(rows), CHASE);
}

/** Best cell-grid offset for the rings: cell values, bits and confidence. */
function splitRings(rows, step = 0.5) {
  const period = BINS / SYMMETRY;
  let best = null;
  for (let off = 0; off < period; off += step) {
    const vals = [];
    const conf = []; // how sure each cell is: distance from the threshold
    let score = 0;
    for (let k = 0; k < RINGS.length; k++) {
      const n = RINGS[k].cells, w = BINS / n;
      const ring = new Float32Array(n);
      for (let j = 0; j < n; j++) {
        const c = off + (j + 0.5) * w;
        let v = 0, cnt = 0;
        for (let x = c - 0.38 * w; x <= c + 0.38 * w; x += 0.5) (v += lerpRow(rows[k], x)), cnt++;
        ring[j] = v / cnt;
      }
      // 2-means threshold, scored by how cleanly the cells split.
      let lo = Math.min(...ring), hi = Math.max(...ring);
      for (let it = 0; it < 8; it++) {
        const mid = (lo + hi) / 2;
        let a = 0, an = 0, b = 0, bn = 0;
        for (const v of ring) v < mid ? ((a += v), an++) : ((b += v), bn++);
        if (!an || !bn) break;
        lo = a / an;
        hi = b / bn;
      }
      const mid = (lo + hi) / 2;
      let within = 0;
      for (const v of ring) within += Math.min((v - lo) ** 2, (v - hi) ** 2);
      score += ((hi - lo) ** 2 * n) / (within + 1e-6 * n);
      vals.push(Array.from(ring, (v) => (v > mid ? 1 : 0)));
      conf.push(Array.from(ring, (v) => Math.abs(v - mid) / (hi - lo + 1e-6)));
    }
    if (!best || score > best.score) best = { score, vals, conf };
  }
  return best;
}

/** Rotations (and Chase flips) of a split; returns {token, errors} or null. */
function decodeSplit(best, chase) {
  // The grid repeats SYMMETRY times around: try each rotation. If the bits
  // do not decode as read, also try flipping the few least certain cells
  // (Chase decoding): a cell sitting right on the threshold is the likeliest
  // to be wrong, and this rescues frames Reed-Solomon alone would drop.
  const order = [];
  for (let k = 0; k < RINGS.length; k++) for (let j = 0; j < RINGS[k].cells; j++) order.push([best.conf[k][j], k, j]);
  order.sort((a, b) => a[0] - b[0]);
  const shaky = order.slice(0, chase).map(([, k, j]) => [k, j]);
  let found = null;
  for (let pass = 0; pass < (chase ? 2 : 1) && !found; pass++) {
    for (let rot = 0; rot < SYMMETRY; rot++) {
      const flips = pass === 0 ? 1 : 1 << chase;
      for (let mask = pass === 0 ? 0 : 1; mask < flips; mask++) {
        const vals = best.vals.map((r) => r.slice());
        for (let b = 0; b < chase; b++) if (mask & (1 << b)) vals[shaky[b][0]][shaky[b][1]] ^= 1;
        const bits = [];
        for (let k = 0; k < RINGS.length; k++) {
          const n = RINGS[k].cells, step = n / SYMMETRY;
          for (let j = 0; j < n; j++) bits.push(vals[k][(j + rot * step) % n]);
        }
        const got = decodeBits(bits);
        if (got && got.errors <= 2) {
          if (found && found.token !== got.token) return null; // ambiguous
          if (!found || got.errors < found.errors) found = got;
        }
      }
    }
  }
  return found;
}

export class NovaReader {
  constructor() {
    this.reset();
  }

  reset() {
    this.avg = null; // averaged radial grid, in the cloud's own frame
    this.rings = null;
    this.ranked = null; // ring scales, best first (re-ranked every few frames)
    this.frames = 0;
    this.turn = 0; // bins turned since the first frame
    this.track = []; // [time ms, turn in radians]
    this.lastSeen = -Infinity;
    this.token = null;
    // Latest numbers for diagnostics: registration quality, decode, turn rate.
    this.stats = { corr: null, decoded: false, errors: null, scale: null, rate: this.stats?.rate ?? null };
  }

  /** 0..1 for a progress bar: gathering frames, then watching the cloud turn. */
  get progress() {
    const span = this.track.length ? this.track.at(-1)[0] - this.track[0][0] : 0;
    return Math.min(1, (this.token ? 0.5 : Math.min(0.45, this.frames / 20)) + 0.5 * Math.min(1, span / LIVE_SPAN));
  }

  /**
   * Has the cloud turned the way a live display turns it? null while there
   * is not enough history yet. The rate is fitted over the watched window,
   * so hand shake does not count.
   */
  live() {
    const tr = this.track;
    if (tr.length < 6 || tr.at(-1)[0] - tr[0][0] < LIVE_SPAN) return null;
    const fit = (pts) => {
      const n = pts.length;
      let st = 0, sa = 0, stt = 0, sta = 0;
      for (const [t, a] of pts) (st += t), (sa += a), (stt += t * t), (sta += t * a);
      const slope = (n * sta - st * sa) / (n * stt - st * st);
      return [slope, (sa - slope * st) / n];
    };
    let [slope, icept] = fit(tr);
    const kept = tr.filter(([t, a]) => Math.abs(a - (slope * t + icept)) < 0.08);
    if (kept.length >= 6 && kept.length < tr.length) [slope, icept] = fit(kept);
    const rate = slope * 1000; // rad/s
    this.stats.rate = rate;
    return rate > SPIN * 0.45 && rate < SPIN * 2.2;
  }

  /** Feed one RGBA frame taken at `now` (ms); returns {view, token, waiting}. */
  push(rgba, n, now = performance.now()) {
    const view = analyze(rgba, n);
    if (!view?.profile) {
      if (now - this.lastSeen > LIVE_LOST) this.reset();
      return { view, token: null };
    }
    if (now - this.lastSeen > LIVE_LOST) this.reset();
    this.lastSeen = now;
    const rows = view.profile;

    if (!this.avg) {
      this.avg = rows.map((r) => Float32Array.from(r));
    } else {
      // How far has the cloud turned? Search near the last angle.
      const corr = (s) => {
        let v = 0;
        let used = 0;
        for (let k = 0; k < rows.length; k += 2, used++) for (let b = 0; b < BINS; b += 1) v += this.avg[k][b] * lerpRow(rows[k], b + s);
        return v / (used * BINS);
      };
      const base = Math.round(this.turn);
      let bestS = base, bestC = -Infinity;
      const scores = new Map();
      for (let s = base - SHIFT; s <= base + SHIFT; s++) {
        const c = corr(s);
        scores.set(s, c);
        if (c > bestC) (bestC = c), (bestS = s);
      }
      this.stats.corr = bestC;
      if (bestC < 0.15) return { view, token: null, waiting: this.token ? "turning" : undefined };
      // Sub-bin peak.
      const cm = scores.get(bestS - 1) ?? corr(bestS - 1), cp = scores.get(bestS + 1) ?? corr(bestS + 1);
      const den = cm - 2 * bestC + cp;
      this.turn = bestS + (den < 0 ? (0.5 * (cm - cp)) / den : 0);
      const a = Math.max(1 / (this.frames + 1), 0.12);
      for (let k = 0; k < rows.length; k++) {
        const avg = this.avg[k];
        for (let b = 0; b < BINS; b++) avg[b] += a * (lerpRow(rows[k], b + this.turn) - avg[b]);
      }
    }
    this.frames++;
    this.track.push([now, this.turn * BIN_RAD]);
    while (this.track.length && now - this.track[0][0] > WINDOW) this.track.shift();
    view.stable = true;

    if (this.frames >= 3) {
      if (!this.ranked || this.frames % 4 === 0) this.ranked = rankScales(this.avg);
      const got = decodeGrid(this.avg, this.ranked);
      this.rings = got.rings; // what was decoded, for diagnostics
      this.stats.decoded = !!got.token;
      this.stats.errors = got.token ? got.errors : null;
      this.stats.scale = got.scale;
      if (got.token) this.token = got.token;
    }
    if (!this.token) return { view, token: null };
    const live = this.live();
    if (live === null) return { view, token: null, waiting: "turning" };
    if (!live) return { view, token: null, waiting: "still" };
    const token = this.token;
    this.reset();
    return { view, token };
  }
}
