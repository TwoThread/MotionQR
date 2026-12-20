import { FIELD_RADIUS, FIELD_SIZE, SITES, parseMesh } from "./mesh-format.js";

// Integrate color over neighborhoods so the dark space between particles
// and video chroma subsampling do not get interpreted as zero bits.
function colorField(data, n) {
  const stride = n + 1;
  const blue = new Int32Array(stride * stride), signal = new Int32Array(blue.length);
  for (let y = 0; y < n; y++) {
    let b = 0, s = 0;
    for (let x = 0; x < n; x++) {
      const i = (y * n + x) * 4;
      const j = (y + 1) * stride + x + 1;
      b += data[i + 2];
      s += data[i] * 100 + data[i + 1] * 22;
      blue[j] = b + blue[j - stride];
      signal[j] = s + signal[j - stride];
    }
  }
  return (x, y, r) => {
    const x0 = Math.round(x - r), x1 = Math.round(x + r);
    const y0 = Math.round(y - r), y1 = Math.round(y + r);
    if (x0 < 0 || y0 < 0 || x1 > n || y1 > n) return 0;
    const a = y0 * stride, b = y1 * stride;
    const power = blue[b + x1] - blue[b + x0] - blue[a + x1] + blue[a + x0];
    if (power < 3 * (x1 - x0) * (y1 - y0)) return 0;
    return (signal[b + x1] - signal[b + x0] - signal[a + x1] + signal[a + x0]) / power;
  };
}

// The data-carrying dots have a different color balance from the outer
// folds. Estimate the projected disk from its centroid and second moments.
function locate(at, n, threshold) {
  let count = 0, x = 0, y = 0, xx = 0, xy = 0, yy = 0;
  for (let j = 4; j < n - 4; j += 3) for (let i = 4; i < n - 4; i += 3) {
    const v = at(i, j, 6);
    if (v < threshold || v > 82) continue;
    count++;
    x += i; y += j;
    xx += i * i; yy += j * j; xy += i * j;
  }
  if (count * 9 < n * n * 0.03) return null;
  const cx = x / count, cy = y / count;
  const ry = 2 * Math.sqrt(yy / count - cy * cy);
  const skew = 4 * (xy / count - cx * cy) / ry;
  const rx = Math.sqrt(4 * (xx / count - cx * cx) - skew * skew);
  if (Math.abs(skew) > rx * 0.5 || !(rx > 0.60 * ry && rx < 1.6 * ry)
      || count * 9 < 0.76 * Math.PI * rx * ry) return null;
  return { cx, cy, rx, ry, skew };
}

const steps = 12;
const rays = Array.from({ length: 32 * steps }, (_, i) => {
  const angle = i * Math.PI / (16 * steps);
  return [Math.cos(angle), Math.sin(angle)];
});

// Refine the color boundary along radial lines. The constant, first and
// second harmonics of the residual describe scale, translation and tilt.
function refine(at, disk, span) {
  const { cx, cy, rx, ry, skew } = disk;
  let count = 0, x = 0, y = 0, size = 0, stretch = 0, shear = 0;
  for (let i = 0; i < rays.length; i += 4) {
    const [c, s] = rays[i], dx = rx * c + skew * s, dy = ry * s;
    const sample = r => at(cx + r * dx, cy + r * dy, 4);
    let best = 10, offset = 0;
    for (let j = -10; j <= 10; j++) {
      const d = j * span / 10;
      const a = sample(0.946 + d), b = sample(1.054 + d);
      if (b < 3 || b > 36 || a < 31 || a > 85) continue;
      const score = a - b - Math.abs(j) * 0.6;
      if (score > best) { best = score; offset = d; }
    }
    if (best <= 10) continue;
    count++;
    size += offset;
    x += 2 * offset * c;
    y += 2 * offset * s;
    stretch += 2 * offset * (c * c - s * s);
    shear += 8 * offset * c * s;
  }
  if (count < 40) return disk;
  return {
    cx: cx + (rx * x + skew * y) / count, cy: cy + ry * y / count,
    rx: rx * (1 + (size + stretch) / count), ry: ry * (1 + (size - stretch) / count),
    skew: skew + rx * shear / count
  };
}

function decodeValues(values) {
  // Try the measured separation between the two hue clusters, then
  // re-check the few least certain samples after video compression.
  let lo = 36, hi = 73;
  for (let pass = 0; pass < 3; pass++) {
    let low = 0, high = 0, count = 0;
    for (const v of values) {
      if (v < (lo + hi) / 2) { low += v; count++; }
      else high += v;
    }
    if (!count || count === 64) return null;
    lo = low / count;
    hi = high / (64 - count);
  }
  if (hi - lo < 14) return null;
  const mid = (hi + lo) / 2;
  const bits = values.map(v => Number(v > mid));
  let frame = parseMesh(bits);
  if (frame) return frame;
  for (let i = 0; i < 64; i++) {
    if (Math.abs(values[i] - mid) > 6) continue;
    bits[i] ^= 1;
    frame = parseMesh(bits);
    if (frame) return frame;
    bits[i] ^= 1;
  }
  return null;
}

function readDisk(at, disk, native = false) {
  const { cx, cy, rx, ry, skew } = disk;
  const radius = Math.min(rx, ry);
  const candidates = [];
  for (let step = 0; step < (native ? 1 : 48); step++) {
    const [c, s] = rays[step * 2];
    const values = SITES.map(([x, y]) => {
      const u = c * x - s * y, v = s * x + c * y;
      const half = radius * (0.083 - 0.030 * Math.abs(x * y));
      return at(cx + rx * u + skew * v, cy + ry * v, half);
    });
    const score = values.reduce((sum, v) => sum + Math.min(18, Math.abs(v - 54)), 0);
    candidates.push({ values, score });
  }
  for (const candidate of candidates.sort((a, b) => b.score - a.score).slice(0, 6)) {
    let values = candidate.values;
    for (let quarter = 0; quarter < (native ? 1 : 4); quarter++) {
      const frame = decodeValues(values);
      if (frame) return frame;
      values = values.map((_, i) => values[(7 - (i & 7)) * 8 + (i >> 3)]);
    }
  }
  return null;
}

export function readMesh(rgba, n) {
  const at = colorField(rgba, n);
  // Try the native square framing first for preview and video imports.
  const r = n * FIELD_RADIUS / FIELD_SIZE;
  const native = readDisk(at, { cx: n / 2, cy: n / 2, rx: r, ry: r, skew: 0 }, true);
  if (native) return native;
  for (const threshold of [32, 37, 28]) {
    const disk = locate(at, n, threshold);
    if (!disk) continue;
    const frame = readDisk(at, disk)
      ?? readDisk(at, refine(at, disk, 0.08))
      ?? readDisk(at, refine(at, refine(at, disk, 0.2), 0.08));
    if (frame) return frame;
  }
  return null;
}
