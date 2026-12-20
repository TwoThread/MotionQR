import { CELLS, RIM, INNER, RIM_WIDTH, LANE_RADII, decodeLane, combineLanes } from "./format.js";
import { readLegacy, parseFixedPhase, SYNC } from "./legacy.js";

// Collect connected bright outlines. Fit the observed ellipse using its
// horizontal chords: their midpoints lie on a line even under camera tilt.
function outlines(gray, n, cutoff, queue, seen) {
  seen.fill(0);
  const rings = [];
  const neighbours = [-1, 1, -n, n, n - 1, n + 1, -n - 1, 1 - n];
  for (let i = n; i < gray.length - n; i++) {
    if (seen[i] || gray[i] < cutoff) continue;
    let end = 1, left = n, right = 0, top = n, bottom = 0;
    queue[0] = i;
    seen[i] = 1;
    for (let j = 0; j < end; j++) {
      const p = queue[j], x = p % n, y = (p / n) | 0;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      if (x === 0 || x === n - 1) continue;
      for (const d of neighbours) {
        const q = p + d;
        if (!seen[q] && gray[q] >= cutoff) {
          seen[q] = 1;
          queue[end++] = q;
        }
      }
    }
    const w = right - left, h = bottom - top;
    if (Math.min(w, h) < n * 0.12 || Math.max(w, h) > 1.7 * Math.min(w, h)
        || end > w * h * 0.24 || end < (w + h) * 1.1) continue;
    const cx = (left + right) / 2, cy = (top + bottom) / 2;
    const min = new Int32Array(h + 1).fill(n), max = new Int32Array(h + 1);
    for (let j = 0; j < end; j++) {
      const x = queue[j] % n, y = Math.floor(queue[j] / n) - top;
      min[y] = Math.min(x, min[y]);
      max[y] = Math.max(x, max[y]);
    }
    let xy = 0, yy = 0, span = 0;
    for (let y = Math.ceil(h / 8); y <= 7 * h / 8; y++) {
      const v = y * 2 / h - 1;
      xy += v * ((min[y] + max[y]) / 2 - cx);
      yy += v * v;
      span += max[y] - min[y];
    }
    if (span < w * h * 0.52) continue;
    const skew = xy / yy;
    const rx = Math.sqrt(w * w / 4 - skew * skew);
    if (rx > w * 0.3) rings.push({ cx, cy, rx, ry: h / 2, skew, w, h });
  }
  return rings.sort((a, b) => b.w - a.w);
}

// Map a unit disk onto the outer ellipse. Perspective moves the inner rim
// off-centre relative to the outer one, giving the direction and amount of tilt.
function projector(outer, inner, gray, n) {
  const { cx, cy, rx, ry, skew } = outer;
  const scale = RIM / (RIM + RIM_WIDTH / 2);
  const correction = scale * (1 - (INNER / RIM) ** 2);
  const dy = inner ? (inner.cy - cy) / ry / correction : 0;
  const dx = inner ? ((inner.cx - cx) / rx / correction - dy * skew / rx) : 0;
  const k = Math.sqrt(1 - dx * dx - dy * dy);
  return (x, y) => {
    const u = x / RIM, v = y / RIM, dot = dx * u + dy * v;
    const factor = 1 + dot / (1 + k);
    const a = (k * u + dx * factor) * scale / (1 + dot);
    const b = (k * v + dy * factor) * scale / (1 + dot);
    const i = Math.round(cy + ry * b) * n + Math.round(cx + rx * a + skew * b);
    return (gray[i] * 2 + gray[i - 1] + gray[i + 1] + gray[i - n] + gray[i + n]) / 6;
  };
}

// Sample around each circle at 16 possible offsets per cell.
const steps = 16;
const angles = Array.from({ length: 32 * steps }, (_, i) => {
  const a = i * Math.PI / (16 * steps);
  return [Math.cos(a), Math.sin(a)];
});

// Each ring rotates freely. Pick the sampling offset that most clearly
// separates its 17 lit marks from its 15 unlit marks. The embedded marker
// then resolves the remaining whole-cell rotation.
function readLane(at, radius) {
  let best = 0, result = null;
  for (let offset = 0; offset < steps; offset++) {
    const values = new Float32Array(32);
    for (let j = 0; j < values.length; j++) {
      const [c, s] = angles[offset + j * steps];
      values[j] = at(radius * s, -radius * c);
    }
    const sorted = values.slice().sort();
    const gap = sorted[15] - sorted[14];
    if (gap < 32 || gap < (sorted[31] - sorted[0]) * 0.32) continue;
    const score = gap + sorted[15];
    if (score <= best) continue;
    const lane = decodeLane(values.map(v => Number(v >= sorted[15])));
    if (lane === null) continue;
    best = score;
    result = lane;
  }
  return result;
}

function movingFrame(at) {
  const lanes = [];
  for (const radius of LANE_RADII) {
    const value = readLane(at, radius);
    if (value === null) return null;
    lanes.push(value);
  }
  return combineLanes(lanes);
}

// First-generation circular videos used a single fixed sync lane.
function fixedFrame(at) {
  const radius = LANE_RADII[3], count = angles.length;
  const levels = angles.map(([c, s]) => at(radius * s, -radius * c));
  if (Math.max(...levels) - Math.min(...levels) < 45) return null;
  let best = -Infinity, offset = 0;
  for (let i = 0; i < levels.length; i++) {
    let score = 0;
    for (let j = 0; j < 32; j++) {
      const index = i + steps * j;
      const v = levels[index % count] + levels[(index + 2) % count] + levels[(index + count - 2) % count];
      score += SYNC[j] ? v : -v;
    }
    if (score > best) { best = score; offset = i; }
  }
  // Odd lanes, including sync, are staggered by half a cell.
  offset -= steps / 2;
  for (const delta of [0, 1, -1, 2, -2, 3, -3]) {
    const [c, s] = angles[(offset + delta + count) % count];
    const cells = CELLS.map(({ x, y }) => at(c * x - s * y, s * x + c * y));
    const low = Math.min(...cells), range = Math.max(...cells) - low;
    for (const f of [0.45, 0.32, 0.60]) {
      const frame = parseFixedPhase(cells.map(v => Number(v > low + f * range)));
      if (frame) return frame;
    }
  }
  return null;
}

export function readPhase(gray, n) {
  const queue = new Int32Array(gray.length), seen = new Uint8Array(gray.length);
  let foundRim = false;
  for (const cutoff of [112, 75, 165]) {
    const rings = outlines(gray, n, cutoff, queue, seen);
    for (const outer of rings) {
      if (outer.w < n * 0.32) continue;
      const inner = rings.find(r => Math.abs(r.w / outer.w - INNER / RIM) < 0.05
        && Math.abs(r.h / outer.h - INNER / RIM) < 0.05
        && Math.hypot(r.cx - outer.cx, r.cy - outer.cy) < outer.w * 0.09);
      foundRim ||= !!inner;
      const at = projector(outer, inner, gray, n);
      const frame = movingFrame(at) ?? fixedFrame(at);
      if (frame) return frame;
    }
  }
  return foundRim ? null : readLegacy(gray, n);
}
