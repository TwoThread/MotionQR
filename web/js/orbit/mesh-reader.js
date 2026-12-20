import { FIELD_RADIUS, FIELD_SIZE, SITES, parseMesh } from "./mesh-format.js";

// Estimate the black level of each channel from the spaces between dots.
// Only use the middle of the viewfinder, away from the display surround.
function blackLevel(data, n) {
  const hist = Array.from({ length: 3 }, () => new Uint32Array(256));
  let count = 0;
  for (let y = Math.floor(n * 0.3); y < n * 0.7; y += 3) {
    for (let x = Math.floor(n * 0.3); x < n * 0.7; x += 3) {
      const i = 4 * (y * n + x);
      for (let c = 0; c < 3; c++) hist[c][data[i + c]]++;
      count++;
    }
  }
  return hist.map(bins => {
    let sum = 0;
    for (let i = 0; i < 60; i++) {
      sum += bins[i];
      if (sum >= count * 0.05) return i;
    }
    return 0;
  });
}

// Integrate color over neighborhoods so the dark space between particles
// and video chroma subsampling do not get interpreted as zero bits.
function colorField(data, n) {
  const black = Math.min(...blackLevel(data, n));

  const stride = n + 1;
  const blue = new Int32Array(stride * stride), signal = new Float64Array(blue.length);
  for (let y = 0; y < n; y++) {
    let b = 0, s = 0;
    for (let x = 0; x < n; x++) {
      const i = (y * n + x) * 4;
      const j = (y + 1) * stride + x + 1;
      b += Math.max(0, data[i + 2] - black);
      s += Math.max(0, data[i] - black) * 100 + Math.max(0, data[i + 1] - black) * 22;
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

// Match the high color cluster in the centre to the sender's palette.
// Auto exposure and white balance change this ratio between cameras.
function calibrated(at, n) {
  const levels = [];
  const radius = Math.round(n * 0.09);
  for (let y = -radius; y <= radius; y += 6) for (let x = -radius; x <= radius; x += 6) {
    const v = at(n / 2 + x, n / 2 + y, 5);
    if (v > 5 && v < 116) levels.push(v);
  }
  if (levels.length < 45) return null;
  levels.sort((a, b) => a - b);
  const hi = levels[Math.floor(levels.length * 0.87)];
  const lo = levels[Math.floor(levels.length * 0.13)];
  if (hi < 30 || hi - lo < 10) return null;
  const scale = 70 / hi;
  return (x, y, r) => scale * at(x, y, r);
}

// Keep only the connected patch of blue particles near the viewfinder
// centre. A page header or bezel can otherwise distort the ellipse fit.
function locate(at, n, threshold) {
  const step = 4, w = Math.floor(n / step), m = Math.floor(w / 2);
  const seen = new Uint8Array(w * w);
  const queue = new Int32Array(w * w);
  let count = 0, x = 0, y = 0, xx = 0, xy = 0, yy = 0;
  let end = 0;
  function add(index) {
    if (seen[index]) return;
    seen[index] = 1;
    const i = index % w, j = Math.floor(index / w);
    if (i < 2 || j < 2 || i >= w - 2 || j >= w - 2) return;
    const v = at(i * step, j * step, 6);
    if (v >= threshold && v <= 95) queue[end++] = index;
  }
  for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) add((m + j) * w + m + i);
  while (count < end) {
    const index = queue[count++];
    const i = (index % w) * step, j = Math.floor(index / w) * step;
    x += i; y += j;
    xx += i * i; yy += j * j; xy += i * j;
    add(index + 1); add(index - 1); add(index + w); add(index - w);
  }
  const area = count * step * step;
  if (area < n * n * 0.025 || area > n * n * 0.5) return null;
  const cx = x / count, cy = y / count;
  const ry = 2 * Math.sqrt(yy / count - cy * cy);
  const skew = 4 * (xy / count - cx * cy) / ry;
  const rx = Math.sqrt(4 * (xx / count - cx * cx) - skew * skew);
  if (Math.abs(skew) > rx * 0.5 || !(rx > 0.60 * ry && rx < 1.6 * ry)
      || area < 0.73 * Math.PI * rx * ry) return null;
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
  const raw = colorField(rgba, n);
  // Try the native square framing first for preview and video imports.
  const r = n * FIELD_RADIUS / FIELD_SIZE;
  const native = readDisk(raw, { cx: n / 2, cy: n / 2, rx: r, ry: r, skew: 0 }, true);
  if (native) return native;
  const at = calibrated(raw, n);
  if (!at) return null;
  for (const threshold of [31, 35, 28]) {
    const disk = locate(at, n, threshold);
    if (!disk) continue;
    const frame = readDisk(at, disk)
      ?? readDisk(at, refine(at, disk, 0.08))
      ?? readDisk(at, refine(at, refine(at, disk, 0.2), 0.08));
    if (frame) return frame;
  }
  return null;
}
