import { travel } from "./travel.js";
import { FLOW, MESH_RADIUS, FIELD_SIZE, meshContour, projectMesh } from "./field.js";
import { drawSphere, SPHERE } from "./sphere.js";

export const DEFAULT = { shape: "Cloud", motion: "Orbit", speed: 1 };
export const SHAPES = ["Cloud", "Seed", "Night", "Sphere"];
export const MOTIONS = ["Orbit", "Bloom", "Wave"];

// The original dot colors at full density (204), from shadow to highlight.
export const PALETTES = {
  Cloud: { start: "#33a5ef", end: "#3381da", background: "#ffffff" },
  Seed: { start: "#492fea", end: "#e0355f", background: "#ffffff" },
  Night: { start: "#412fcc", end: "#21b4cc", background: "#000000" },
  Sphere: SPHERE,
};

function rgb(hex) {
  const value = parseInt(hex.slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

// Match the scanner's grayscale weights. Gradients crossing the background
// brightness have a region where dots disappear entirely.
export function lowContrast({ start, end, background }) {
  const luma = hex => {
    const [r, g, b] = rgb(hex);
    return (77 * r + 150 * g + 29 * b) / 256;
  };
  const bg = luma(background), a = luma(start) - bg, b = luma(end) - bg;
  return a * b <= 0 || Math.min(Math.abs(a), Math.abs(b)) < 60;
}

// Blend only after overlapping dots have accumulated. The blue byte stores
// total density and the red byte stores the share from the gradient's end.
function colorize(data, colors) {
  const bg = rgb(colors.background);
  const delta = hex => rgb(hex).map((v, i) => (v - bg[i]) / 204);
  const start = delta(colors.start), end = delta(colors.end);
  for (let i = 0; i < data.length; i += 4) {
    const b = Math.min(data[i], data[i + 2]), a = data[i + 2] - b;
    data[i] = bg[0] + a * start[0] + b * end[0];
    data[i + 1] = bg[1] + a * start[1] + b * end[1];
    data[i + 2] = bg[2] + a * start[2] + b * end[2];
  }
}

const { sin, cos, sqrt } = Math;
const buffers = new WeakMap();
let surface, cloudSurface, seedSurface;

// Derive the slow, whole-body turn and breath from the ID.
// The faster local trajectories carry the recoverable motion packets.
const signatures = new WeakMap();
function signature(shown) {
  const frames = shown.origin ?? shown;
  if (!signatures.has(frames)) {
    let seed = 0;
    for (const frame of frames) for (const bit of frame) seed = Math.imul(seed, 31) + bit;
    signatures.set(frames, (seed >>> 0) * (2 * Math.PI / 4294967296));
  }
  return signatures.get(frames);
}

/** The three spots of the code nearest to a dot, and how much it follows each. */
function follow(x, y) {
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
  return { a0, a1, a2, p: p / total, q: q / total, h: h / total };
}

// Attach each dot on the sheet to the three nearest samples once.
function buildSurface(cloud = false) {
  // A repeatable scatter keeps each grain attached to its own patch.
  let state = 0x109def;
  const jitter = () => ((state = Math.imul(state, 1664525) + 1013904223 >>> 0) / 4294967296 - 0.5);
  const points = [];
  projectMesh("Orbit", 0, (px, py, depth, radius, u, v, wave) => {
    const x = px / MESH_RADIUS + (cloud ? 0.043 * jitter() : 0);
    const y = py / MESH_RADIUS + (cloud ? 0.043 * jitter() : 0);
    const edge = Math.min(1, Math.max(0, (sqrt(x * x + y * y) - 0.68) / 0.43));
    points.push({ x, y, u, v, wave, depth, radius, edge, ...follow(x, y) });
  });
  return points;
}

// The same outline, filled the way a sunflower sets its seeds: each dot a
// golden angle after the last. Nothing folds over anything, so every dot is
// seen, and the light runs through the spirals.
const SEEDS = 1900;
function buildSeed() {
  return Array.from({ length: SEEDS }, (_, i) => {
    const r = sqrt((i + 0.5) / SEEDS), angle = i * Math.PI * (3 - sqrt(5)), reach = r * meshContour(angle);
    const x = reach * cos(angle), y = reach * sin(angle);
    const edge = Math.min(1, Math.max(0, (reach - 0.68) / 0.43));
    return { x, y, u: angle, v: 1.1 * r, wave: 0, depth: 1 - r * r, radius: 1, edge, ...follow(x, y) };
  });
}

/** `frames`: the patterns of an ID, or a Stream of one code after another. */
export function draw(g, frames, design, seconds, time = seconds * design.speed) {
  const n = g.canvas.width, scale = n / FIELD_SIZE;
  let buffer = buffers.get(g);
  if (!buffer || buffer.image.width !== n) {
    buffer = { image: g.createImageData(n, n), offsets: new Float32Array(64),
      vx: new Float32Array(64), vy: new Float32Array(64) };
    buffers.set(g, buffer);
  }
  const { image, offsets, vx, vy } = buffer;
  const sphere = design.shape === "Sphere";
  travel(frames, seconds, offsets, sphere);
  const colors = design.colors?.[design.shape];
  if (sphere) {
    drawSphere(image, offsets, design.motion, time, signature(frames), colors);
    g.putImageData(image, 0, 0);
    return;
  }
  for (let i = 0; i < 64; i++) {
    vx[i] = offsets[i] * FLOW[i].dx;
    vy[i] = offsets[i] * FLOW[i].dy;
  }
  const cloud = design.shape !== "Night", seeds = design.shape === "Seed";
  const points = seeds ? (seedSurface ??= buildSeed()) : cloud ? (cloudSurface ??= buildSurface(true)) : (surface ??= buildSurface());
  const data = image.data;
  new Uint32Array(data.buffer).fill(0xff000000);
  const t = time * 0.56;
  const orbit = design.motion === "Orbit", isWave = design.motion === "Wave";
  const seed = signature(frames);
  const rotation = (orbit ? 0.145 : 0.075) * sin(t + seed);
  const zoom = MESH_RADIUS * scale * (0.976 + (orbit || isWave ? 0.014 : 0.036) * cos(1.4 * t + seed));
  const rc = zoom * cos(rotation), rs = zoom * sin(rotation);
  const bend = (isWave ? 0.034 : 0.022) * sin(1.6 * t + seed);
  const skew = 0.02 * cos(t * 1.35 - seed);
  for (const { x, y, u, v, wave, depth, radius, edge, a0, a1, a2, p, q, h } of points) {
    const mx = p * vx[a0] + q * vx[a1] + h * vx[a2];
    const my = p * vy[a0] + q * vy[a1] + h * vy[a2];
    const influence = Math.min(1, Math.max(0, 1.9 - 3.25 * edge));
    const d = (p * offsets[a0] + q * offsets[a1] + h * offsets[a2]) * influence;
    const turn = edge * 0.014 * sin(2 * v + t);
    const swell = edge * 0.01 * sin(3 * u + 4 * v + t);
    // Let the interior eddies drift while preserving the silhouette for alignment.
    const ripple = cloud ? 0.019 * (1 - edge) * sin(10 * x + 4 * y + wave + t) : 0;
    const fx = x * (1 + swell) + ripple * y - y * turn + mx * 0.0012 * influence;
    const fy = y * (1 + swell) - ripple * x + x * turn + my * 0.0012 * influence;
    const rx = rc * fx - rs * fy, ry = rs * fx + rc * fy;
    const cx = n / 2 + (1 + bend) * rx + skew * ry;
    const cy = n / 2 + (1 - bend) * ry + skew * rx;
    const light = (0.5 + 0.5 * sin(2 * u + 6 * v + 1.6 * wave - t)) ** 2;
    const strength = (0.23 + 0.77 * light) * (0.6 + 0.4 * depth);
    // Cloud accumulates ink density. Invert it once after all grains overlap.
    const blue = cloud ? 106 + 77 * strength : 110 + 80 * strength;
    const green = colors ? 0 : blue * (cloud ? 0.44 + 0.18 * light : 0.23 + 0.65 * light);
    const red = colors ? blue * light : blue * (cloud ? 0.08 + 0.10 * light : 0.32 - 0.16 * light);
    const base = (1.60 + 0.60 * strength + 0.16 * depth) * scale * (0.68 + 0.32 * radius) + 0.53;
    // Depth changes the apparent area gradually. Limit the radius and
    // peak emission even where the folds overlap.
    const size = seeds ? (5.1 + 3.6 * strength) * scale * Math.exp(0.03 * d) + 0.5 : Math.min(2.75 * scale + 0.52, (cloud ? base * 0.79 : base) * Math.exp(0.024 * d));
    const shading = Math.min(1.42, 0.90 * Math.exp(0.081 * d));
    if (cx < size || cy < size || cx >= n - size || cy >= n - size) continue;
    const inv = 1 / (size * size);
    for (let j = Math.ceil(cy - size); j <= cy + size; j++) {
      const dy = (j - cy) ** 2;
      for (let i = Math.ceil(cx - size); i <= cx + size; i++) {
        const alpha = 1 - ((i - cx) ** 2 + dy) * inv;
        if (alpha <= 0) continue;
        const k = 4 * (j * n + i);
        const weight = Math.min(shading * Math.min(1, 1.5 * alpha), (204 - data[k + 2]) / blue);
        data[k] += red * weight;
        data[k + 1] += green * weight;
        data[k + 2] += blue * weight;
      }
    }
  }
  if (colors) {
    colorize(data, colors);
  } else if (cloud) {
    for (let i = 0; i < data.length; i += 4) {
      const b = data[i + 2];
      data[i + 2] = 255 - data[i];
      data[i + 1] = 255 - data[i + 1];
      data[i] = 255 - b;
    }
  }
  g.putImageData(image, 0, 0);
}
