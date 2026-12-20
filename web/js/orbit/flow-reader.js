import { FLOW } from "./flow-field.js";
import { parseDrift } from "./drift-format.js";

function pixel(gray, n, x, y) {
  const i = x | 0, j = y | 0, p = j * n + i;
  const u = x - i, v = y - j;
  return (gray[p] * (1 - u) + gray[p + 1] * u) * (1 - v)
    + (gray[p + n] * (1 - u) + gray[p + n + 1] * u) * v;
}

function basis({ angle, aspect, shear, r }) {
  const c = Math.cos(angle) * r, s = Math.sin(angle) * r;
  return {
    xx: c * (1 + aspect) + s * shear, xy: -s * (1 + aspect) + c * shear,
    yx: s * (1 - aspect) + c * shear, yy: c * (1 - aspect) - s * shear
  };
}

// After compensating for phone and logo motion, compare dot travel
// along both local tangents. The changing area covered by the dots
// supplies a second observation when individual dots blur together.
function measureFlow(prev, next, n, pose, other, dt) {
  const values = new Float32Array(64);
  const half = Math.max(3, Math.round(pose.r * 0.085));
  const amount = Math.min(0.014, 0.067 * dt);
  const a = basis(pose), b = basis(other);
  for (let j = 0; j < 64; j++) {
    const { x, y, dx, dy } = FLOW[j];
    const cx = pose.x + x * a.xx + y * a.xy;
    const cy = pose.y + x * a.yx + y * a.yy;
    const ox = other.x + x * b.xx + y * b.xy - cx;
    const oy = other.y + x * b.yx + y * b.yy - cy;
    const vx = amount * (dx * b.xx + dy * b.xy);
    const vy = amount * (dx * b.yx + dy * b.yy);
    const margin = half + 2 + Math.max(Math.abs(vx), Math.abs(vy));
    if (Math.min(cx, cy, n - cx, n - cy, cx + ox, cy + oy, n - cx - ox, n - cy - oy) < margin) return null;
    let positive = 0, negative = 0, before = 0, after = 0;
    for (let v = Math.round(cy) - half; v <= cy + half; v++) {
      for (let u = Math.round(cx) - half; u <= cx + half; u++) {
        const val = prev[v * n + u];
        const r2 = ((u - cx) ** 2 + (v - cy) ** 2) / (half * half);
        if (r2 >= 1) continue;
        const w = Math.min(1, 2 * (1 - r2));
        before += val * w;
        after += w * pixel(next, n, u + ox, v + oy);
        positive += w * Math.abs(val - pixel(next, n, u + ox + vx, v + oy + vy));
        negative += w * Math.abs(val - pixel(next, n, u + ox - vx, v + oy - vy));
      }
    }
    values[j] = (after - before) / (after + before || 1) + 0.12 * (negative - positive) / (positive + negative || 1);
  }
  return values;
}

function flowPacket(values, group) {
  if (values.reduce((sum, v) => sum + Math.abs(v), 0) < 1.4) return null;
  const bits = Array.from(values, v => Number(v > 0));
  const packet = parseDrift(bits, group);
  if (packet || group == null) return packet;
  const weak = Array.from(values.keys()).sort((a, b) => Math.abs(values[a]) - Math.abs(values[b]));
  for (const i of weak.slice(0, 5)) {
    bits[i] ^= 1;
    const frame = parseDrift(bits, group);
    bits[i] ^= 1;
    if (frame?.group === group) return frame;
  }
  return null;
}

// Compare frames far enough apart for small dots to move measurably.
// Prefer a second interval over waiting for another cycle after a miss.
export function readFlow(history, current, n, group) {
  const candidates = history.filter(item => item.pose)
    .sort((a, b) => Math.abs(current.now - a.now - 72) - Math.abs(current.now - b.now - 72));
  for (const previous of candidates.slice(0, 2)) {
    const dt = (current.now - previous.now) / 1000;
    if (dt < 0.023 || Math.abs(current.pose.r / previous.pose.r - 1) > 0.12) continue;
    const values = measureFlow(previous.gray, current.gray, n, previous.pose, current.pose, dt);
    if (!values) continue;
    const packet = flowPacket(values, group);
    if (packet) return { ...packet, flow: true };
  }
  return null;
}
