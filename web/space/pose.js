import { meshContour, sphereContour } from "./field.js";

// Sensor noise: the median difference of a pixel from its two neighbours.
function grain(gray, n) {
  const histogram = new Uint32Array(256);
  let count = 0;
  for (let p = n + 1; p < gray.length - 1; p += 37, count++) {
    histogram[Math.abs(gray[p] - ((gray[p - 1] + gray[p + 1]) >> 1))]++;
  }
  let i = 0;
  for (let sum = histogram[0]; sum < count / 2; sum += histogram[++i]);
  return i;
}

// 3 x 3 mean. Sensor noise is what hides the dots in a dim room; the dots
// are wider than this and survive it.
let rows = new Uint16Array(0);
function smooth(gray, n) {
  if (rows.length !== gray.length) rows = new Uint16Array(gray.length);
  for (let y = 0; y < n; y++) {
    const p = y * n;
    rows[p] = 2 * gray[p] + gray[p + 1];
    for (let x = 1; x < n - 1; x++) rows[p + x] = gray[p + x - 1] + gray[p + x] + gray[p + x + 1];
    rows[p + n - 1] = 2 * gray[p + n - 1] + gray[p + n - 2];
  }
  for (let y = 0; y < n; y++) {
    const p = y * n, up = y ? p - n : p, down = y < n - 1 ? p + n : p;
    for (let x = 0; x < n; x++) gray[p + x] = (rows[up + x] + rows[p + x] + rows[down + x]) / 9;
  }
}

// A phone brightens the picture of a dark screen, and the room around it
// comes up too. Things in the room can look like fields of dots, so several
// are kept and the outline decides.
const MOST = 4;

// Find connected fields of dots anywhere in the camera square. Small
// blocks bridge gaps between individual dots even when focus is soft.
function findFields(gray, n, STEP, minimum) {
  const w = Math.floor(n / STEP);
  const low = new Uint8Array(w * w), high = new Uint8Array(w * w);
  const ranges = new Uint32Array(256);
  let top = 0;
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
    let min = 255, max = 0;
    for (let j = 0; j < STEP; j++) {
      const start = (y * STEP + j) * n + x * STEP;
      for (let p = start; p < start + STEP; p++) {
        const v = gray[p];
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    low[y * w + x] = min;
    high[y * w + x] = max;
    ranges[max - min]++;
    if (max > top) top = max;
  }
  // The flattest blocks show how much of the texture is only noise. Black
  // hides noise, so look at the blocks that are not black when there are
  // enough of them: a wall behind a dark screen can be very grainy.
  const lit = new Uint32Array(256);
  let lits = 0;
  for (let i = 0; i < low.length; i++) if (low[i] > 24) { lit[high[i] - low[i]]++; lits++; }
  const [counts, need] = lits > w * w * 0.15 ? [lit, lits * 0.12] : [ranges, w * w * 0.08];
  let flat = 0;
  for (let sum = 0; flat < 255; flat++) if ((sum += counts[flat]) > need) break;
  const texture = minimum ?? Math.max(5, 12 * Math.min(1, top / 200), Math.min(24, 1.7 * flat));
  const active = new Uint8Array(w * w);
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (high[i] - low[i] <= texture || high[i] <= Math.min(19, 0.3 * top)) continue;
    // A white canvas against a dark page can create a connected two-block
    // border after scaling. Require texture across both axes of a bright tile.
    if (high[i] > 0.65 * top) {
      let across = 0, down = 0;
      const origin = y * STEP * n + x * STEP;
      for (let j = 0; j < STEP; j++) {
        const row = origin + j * n, col = origin + j;
        across += Math.abs(gray[row] - gray[row + STEP - 1]);
        down += Math.abs(gray[col] - gray[col + (STEP - 1) * n]);
      }
      if (Math.min(across, down) < 1.2 * texture) continue;
    }
    active[i] = 1;
  }
  // Exclude thin lines such as a screen bezel or adjacent UI text.
  const raw = active.slice();
  for (let i = 0; i < raw.length; i++) {
    if (!raw[i]) continue;
    if (i < w || i >= raw.length - w || !((i + 1) % w) || !(i % w)) {
      active[i] = 0;
      continue;
    }
    const neighbours = raw[i - 1] + raw[i + 1] + raw[i + w] + raw[i - w]
      + raw[i - w - 1] + raw[i - w + 1] + raw[i + w - 1] + raw[i + w + 1];
    if (neighbours < 5) active[i] = 0;
  }
  const queue = new Int32Array(w * w), outer = new Int32Array(w * w);
  const directions = [-w, -1, 1, w];
  const fields = [];
  for (let i = 0; i < active.length; i++) {
    if (!active[i]) continue;
    let count = 1, sx = 0, sy = 0, moment = 0;
    queue[0] = i;
    active[i] = 0;
    for (let j = 0; j < count; j++) {
      const k = queue[j], x = k % w, y = Math.floor(k / w);
      sx += x;
      sy += y;
      moment += x * x + y * y;
      for (const d of directions) {
        if (!active[k + d]) continue;
        active[k + d] = 0;
        queue[count++] = k + d;
      }
    }
    if (count < 100) continue;
    // Overexposed dots melt into plain patches without any texture. Count
    // what the field encloses as part of it.
    const own = new Uint8Array(active.length);
    for (let j = 0; j < count; j++) own[queue[j]] = 1;
    let end = 0;
    const visit = k => { if (!own[k]) { own[k] = 2; outer[end++] = k; } };
    for (let j = 0; j < w; j++) { visit(j); visit((w - 1) * w + j); visit(j * w); visit(j * w + w - 1); }
    for (let j = 0; j < end; j++) {
      const k = outer[j], x = k % w;
      if (x) visit(k - 1);
      if (x < w - 1) visit(k + 1);
      if (k >= w) visit(k - w);
      if (k < own.length - w) visit(k + w);
    }
    for (let k = 0; k < own.length; k++) {
      if (own[k]) continue;
      const x = k % w, y = Math.floor(k / w);
      count++;
      sx += x;
      sy += y;
      moment += x * x + y * y;
    }
    if (count < 160) continue;
    const x = sx / count, y = sy / count;
    const r = Math.sqrt(2 * (moment / count - x * x - y * y));
    if (count < 0.48 * Math.PI * r * r || r > w * 0.52) continue;
    fields.push({ count, x: (x + 0.5) * STEP, y: (y + 0.5) * STEP, r: r * STEP, angle: 0, aspect: 0, shear: 0 });
  }
  fields.sort((a, b) => b.count - a.count);
  return { fields: fields.slice(0, MOST), low, high, w, STEP };
}

const rays = Array.from({ length: 128 }, (_, i) => {
  const a = 2 * Math.PI * i / 128;
  return { a, x: Math.cos(a), y: Math.sin(a) };
});

// Is the surface drawn in ink on a white screen, or in light on a dark one?
// The screen just outside the outline shows the background. The inside
// alone cannot tell: a phone overexposes a dark screen until the glowing
// dots cover more of it than the gaps do.
function onWhite(gray, n, pose) {
  const middle = (values, q = 0.5) => values.sort((a, b) => a - b)[Math.floor(q * (values.length - 1))];
  const around = [], inside = [];
  // Sphere fills more of its square. Sample close to the rim so the room
  // beyond the screen doesn't decide whether the dots are light or dark.
  for (const { x, y } of rays) {
    for (const d of [1.055, 1.07, 1.085]) {
      const u = Math.round(pose.x + d * pose.r * x), v = Math.round(pose.y + d * pose.r * y);
      if (u >= 0 && v >= 0 && u < n && v < n) around.push(gray[v * n + u]);
    }
  }
  const r = Math.floor(pose.r * 0.55);
  for (let y = Math.max(0, Math.floor(pose.y) - r); y < Math.min(n, pose.y + r); y += 3) {
    for (let x = Math.max(0, Math.floor(pose.x) - r); x < Math.min(n, pose.x + r); x += 3) inside.push(gray[y * n + x]);
  }
  const dark = middle(inside, 0.02), light = middle(inside, 0.98);
  const background = middle(around.length >= 40 ? around : inside);
  return light - background < background - dark;
}

// Turn the image into the amount of ink (or light) of the dots alone, on
// one scale. The background level is estimated around every point, so a
// reflection or a shadow across the screen does not count as dots.
function isolate(gray, n, { low, high, w, STEP }, white, noise) {
  const TILE = Math.round(30 / STEP); // blocks per background tile
  const m = Math.ceil(w / TILE), raw = new Float32Array(m * m), level = new Float32Array(m * m);
  const source = white ? high : low;
  for (let y = 0; y < m; y++) for (let x = 0; x < m; x++) {
    let best = white ? 0 : 255;
    for (let j = y * TILE - 2; j < (y + 1) * TILE + 2; j++) for (let i = x * TILE - 2; i < (x + 1) * TILE + 2; i++) {
      if (i < 0 || j < 0 || i >= w || j >= w) continue;
      const v = source[j * w + i];
      best = white ? Math.max(best, v) : Math.min(best, v);
    }
    raw[y * m + x] = best;
  }
  // Near the edge of the screen a tile may see only the room behind it:
  // take the level from the neighbours that do see a white screen.
  for (let y = 0; y < m; y++) for (let x = 0; x < m; x++) {
    let best = raw[y * m + x];
    for (let j = Math.max(0, y - 1); j <= Math.min(m - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(m - 1, x + 1); i++) {
      if (white) best = Math.max(best, raw[j * m + i]);
    }
    level[y * m + x] = best;
  }
  const sorted = Array.from(white ? level : high).sort((a, b) => a - b);
  const reference = sorted[Math.floor(sorted.length * (white ? 0.8 : 0.98))];
  const gain = Math.min(4, 220 / Math.max(1, reference)) * (white ? -1 : 1);
  // The level is the extreme of a tile, so plain noise sits beyond it.
  const floor = 2.5 * noise * Math.abs(gain);
  const size = TILE * STEP;
  const column = Array.from({ length: n }, (_, x) => {
    const f = Math.min(m - 1, Math.max(0, x / size - 0.5)), i = Math.min(m - 2, Math.floor(f));
    return { i, u: f - i };
  });
  const line = new Float32Array(m);
  for (let y = 0; y < n; y++) {
    const { i: j, u: v } = column[y];
    for (let x = 0; x < m; x++) line[x] = level[j * m + x] * (1 - v) + level[(j + 1) * m + x] * v;
    for (let x = 0, p = y * n; x < n; x++, p++) {
      const { i, u } = column[x];
      const background = line[i] * (1 - u) + line[i + 1] * u;
      const value = gain * (gray[p] - background) - floor;
      // Dots can be pure black. Let outline reject flat screen edges.
      gray[p] = value < 0 ? 0 : value > 255 ? 255 : value;
    }
  }
  return Math.abs(gain);
}

/**
 * Find the surface in a grayscale frame. The frame is replaced by the
 * light of the dots alone. Returns {x, y, r, angle, aspect, shear} or null.
 */
export function locate(gray, n) {
  let noise = grain(gray, n);
  const noisy = noise > 2;
  const original = gray.slice();
  if (noisy) {
    smooth(gray, n);
    noise /= 3;
  }
  const clean = noisy ? gray.slice() : original;
  // Look for a small, distant surface on a finer grid.
  for (const step of [6, 4]) {
    const found = findFields(clean, n, step);
    for (const field of found.fields) {
      if (field.r < 44) continue;
      gray.set(clean);
      const gain = isolate(gray, n, found, onWhite(clean, n, field), noise);
      const pose = outline(gray, n, field, Math.max(7, 4.5 * noise * gain));
      if (pose) return pose;
    }
  }
  if (!noisy) return null;
  // Smoothing can wash out faint dots on a dark screen: try them as they are.
  for (const field of findFields(original, n, 6, 12).fields) {
    if (field.r < 44 || onWhite(original, n, field)) continue;
    gray.set(original);
    const pose = outline(gray, n, field, 7);
    if (pose) return pose;
  }
  return null;
}

// The asymmetric silhouette gives scale and rotation without a border.
// Ignore isolated pixels outside the mesh and reject occluded rays.
function outline(gray, n, pose, texture) {
  const samples = [];
  for (const { x, y, a } of rays) {
    let count = 0;
    for (let d = Math.ceil(pose.r * 1.24); d > pose.r * 0.68; d--) {
      const u = Math.round(pose.x + d * x), v = Math.round(pose.y + d * y);
      if (u < 1 || v < 1 || u >= n - 1 || v >= n - 1) continue;
      const k = v * n + u;
      const value = Math.max(gray[k], gray[k - 1], gray[k + 1], gray[k - n], gray[k + n]);
      const low = Math.min(gray[k], gray[k - 1], gray[k + 1], gray[k - n], gray[k + n]);
      if (value > 19 && value - low > texture) count++;
      else count = 0;
      if (count >= 2) {
        // A colored canvas can be bright enough to look like a dot at
        // its border. Require texture just inside the edge as well.
        const m = Math.round(pose.y + (d - 4) * y) * n + Math.round(pose.x + (d - 4) * x);
        const inner = Math.max(gray[m], gray[m + 1], gray[m - 1], gray[m - n], gray[m + n]);
        const innerLow = Math.min(gray[m], gray[m + 1], gray[m - 1], gray[m - n], gray[m + n]);
        if (inner < 19 || inner - innerLow < texture * 0.5) continue;
        samples.push({ x: u, y: v, a, d });
        break;
      }
    }
  }
  if (samples.length < 95) return null;
  return fit(samples, { ...pose }, meshContour) ?? fit(samples, pose, sphereContour);
}

function fit(samples, pose, contour) {
  pose.r /= 1.06;
  let best = Infinity;
  for (let i = -22; i <= 22; i++) {
    const angle = i * 0.04;
    let error = 0;
    for (const p of samples) error += Math.min(0.02, (p.d / pose.r - contour(p.a - angle)) ** 2);
    if (error < best) { best = error; pose.angle = angle; }
  }
  // A tilted screen stretches the silhouette along one axis. Fit its
  // second harmonic along with translation, scale and rotation.
  for (let iter = 0; iter < 9; iter++) {
    let dx = 0, dy = 0, dr = 0, da = 0, aspect = 0, shear = 0, weight = 0, residual = 0;
    for (const p of samples) {
      const ux = p.x - pose.x, uy = p.y - pose.y;
      const x = (1 - pose.aspect) * ux - pose.shear * uy;
      const y = (1 + pose.aspect) * uy - pose.shear * ux;
      const d = Math.sqrt(x * x + y * y);
      const a = Math.atan2(y, x) - pose.angle;
      const error = d / pose.r - contour(a);
      const w = 1 / (1 + (error / (iter ? 0.045 : 0.10)) ** 2);
      const gradient = (contour(a + 0.01) - contour(a - 0.01)) * 50;
      dx += w * error * x / d;
      dy += w * error * y / d;
      dr += w * error;
      aspect += w * error * (x * x - y * y) / (d * d);
      shear += w * error * (2 * x * y) / (d * d);
      da -= w * error * gradient;
      weight += w;
      residual += Math.min(0.12, Math.abs(error));
    }
    pose.x += 2 * pose.r * dx / weight;
    pose.y += 2 * pose.r * dy / weight;
    pose.r *= 1 + dr / weight;
    pose.angle += 2 * da / weight;
    pose.aspect += 1.6 * aspect / weight;
    pose.shear += 1.6 * shear / weight;
    if (iter === 8 && residual / samples.length > 0.05) return null;
  }
  const det = 1 - pose.aspect ** 2 - pose.shear ** 2;
  if (!Number.isFinite(det) || det < 0.966) return null;
  pose.r /= det;
  return pose;
}
