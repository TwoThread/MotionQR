import { travel } from "./travel.js";
import { contour, FLOW, RADIUS } from "./flow-field.js";

const { sin, cos, sqrt } = Math;
const buffers = new WeakMap();
let surface;

// Derive the slow, whole-body turn and breath from all four ID words.
// The faster local trajectories carry the recoverable motion packets.
const signatures = new WeakMap();
function signature(frames) {
  if (!signatures.has(frames)) {
    let seed = 0;
    for (const frame of frames) for (const bit of frame) seed = Math.imul(seed, 31) + bit;
    signatures.set(frames, (seed >>> 0) * (2 * Math.PI / 4294967296));
  }
  return signatures.get(frames);
}

// Attach each dot on the sheet to the three nearest samples once.
function buildSurface() {
  const points = [];
  for (let row = -56; row <= 56; row++) for (let col = -56; col <= 56; col++) {
    const u = col / 55, v = row / 55;
    const r = sqrt(u * u + v * v);
    if (r > 1) continue;
    const z = sqrt(1 - r * r);
    const a = Math.atan2(v, u) + 0.58 * z + 0.11 * sin(5 * v + 3 * u);
    const rho = r * (1 + (contour(a) - 1) * r ** 3);
    const x = rho * cos(a), y = rho * sin(a);
    let a0 = 0, a1 = 0, a2 = 0, p = 0, q = 0, h = 0;
    for (let j = 0; j < FLOW.length; j++) {
      const d = (FLOW[j].x - x) ** 2 + (FLOW[j].y - y) ** 2;
      const w = 1 / (0.000048 + d * d);
      if (w > p) {
        h = q; a2 = a1; q = p; a1 = a0; p = w; a0 = j;
      } else if (w > q) {
        h = q; a2 = a1; q = w; a1 = j;
      } else if (w > h) { h = w; a2 = j; }
    }
    const total = p + q + h;
    points.push({ x, y, u, v, z, r, a, a0, a1, a2, p: p / total, q: q / total, h: h / total });
  }
  return points;
}

export function drawFlow(g, design, frames, seconds, time) {
  const n = g.canvas.width, radius = n * RADIUS;
  let buffer = buffers.get(g);
  if (!buffer || buffer.image.width !== n) {
    buffer = { image: g.createImageData(n, n), offsets: new Float32Array(64),
      vx: new Float32Array(64), vy: new Float32Array(64) };
    buffers.set(g, buffer);
  }
  const { image, offsets, vx, vy } = buffer;
  travel(frames, seconds, offsets);
  for (let i = 0; i < 64; i++) {
    vx[i] = offsets[i] * FLOW[i].dx;
    vy[i] = offsets[i] * FLOW[i].dy;
  }
  surface ??= buildSurface();
  const data = image.data;
  new Uint32Array(data.buffer).fill(0xff000000);
  const t = time * 0.56;
  const orbit = design.motion === "Orbit", wave = design.motion === "Wave";
  const seed = signature(frames);
  const rotation = (orbit ? 0.24 : 0.12) * sin(t + seed);
  const zoom = radius * (0.955 + (orbit || wave ? 0.024 : 0.052) * cos(1.4 * t + seed));
  const rc = zoom * cos(rotation), rs = zoom * sin(rotation);
  const bend = (wave ? 0.062 : 0.043) * sin(1.6 * t + seed);
  const skew = 0.042 * cos(t * 1.35 - seed);
  for (const { x, y, u, v, z, r, a, a0, a1, a2, p, q, h } of surface) {
    const mx = p * vx[a0] + q * vx[a1] + h * vx[a2];
    const my = p * vy[a0] + q * vy[a1] + h * vy[a2];
    const d = p * offsets[a0] + q * offsets[a1] + h * offsets[a2];
    const edge = r ** 8;
    const fold = sin(6 * u + 8 * v + 3 * z - t) + 0.55 * cos(8 * u - 5 * v + t);
    const roll = (orbit ? 2 * a + z * 7 : wave ? 7 * y + 3 * x : 10 * z) - t * 1.4;
    const turn = edge * (0.052 * sin(3 * a + 1.3 * t) + 0.001 * d);
    const bulge = (0.004 + 0.007 * edge) * fold;
    const fx = x * (1 + bulge) - y * turn + mx * 0.00155;
    const fy = y * (1 + bulge) + x * turn + my * 0.00155;
    const rx = rc * fx - rs * fy, ry = rs * fx + rc * fy;
    const cx = n / 2 + (1 + bend) * rx + skew * ry;
    const cy = n / 2 + (1 - bend) * ry + skew * rx;
    const light = (0.5 + 0.5 * sin(roll + 1.6 * fold + seed)) ** 2;
    const ripple = 0.5 + 0.5 * cos(48 * u + 13 * v + 2 * sin(14 * v) + 9 * z);
    const blue = 130 + 120 * light;
    const green = 33 + 209 * light;
    const red = 67 - 46 * light;
    const size = (1.85 + 1.15 * ripple + 0.35 * light + 0.3 * edge) * n / 800 * Math.exp(0.049 * d) + 0.43;
    if (cx < size || cy < size || cx >= n - size || cy >= n - size) continue;
    const inv = 1 / (size * size);
    for (let j = Math.ceil(cy - size); j <= cy + size; j++) {
      const dy = (j - cy) ** 2;
      for (let i = Math.ceil(cx - size); i <= cx + size; i++) {
        const alpha = 1 - ((i - cx) ** 2 + dy) * inv;
        if (alpha <= 0) continue;
        const k = 4 * (j * n + i), weight = Math.min(1, 1.5 * alpha);
        data[k] += red * weight;
        data[k + 1] += green * weight;
        data[k + 2] += blue * weight;
      }
    }
  }
  g.putImageData(image, 0, 0);
}
