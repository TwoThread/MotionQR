import { FLOW, SPHERE_RADIUS, sphereContour } from "./field.js";

const { sin, cos, PI, min, max, sqrt, exp } = Math;
export const SPHERE = { start: "#492fea", end: "#ffde60", background: "#000000" };
const sky = [SPHERE.start, "#3513fe", "#9420ff", "#fb26db", "#ff517b", SPHERE.end];
const ground = [SPHERE.start, "#7027ec", "#ae30db", "#f953ad", "#ffe6fa", "#ff2284", "#ff1248", "#ff3f25", "#ffab37"];

export function sphereGradient({ start, end }) {
  return start === SPHERE.start && end === SPHERE.end ? sky : [start, end];
}

function ramp(stops) {
  const colors = stops.map(hex => parseInt(hex.slice(1), 16));
  return Array.from({ length: 256 }, (_, i) => {
    const u = i * (colors.length - 1) / 255, j = min(colors.length - 2, Math.floor(u));
    return [16, 8, 0].map(shift => {
      const a = (colors[j] >> shift) & 255, b = (colors[j + 1] >> shift) & 255;
      return a + (b - a) * (u - j);
    });
  });
}

// Wrap a continuous grid over the visible hemisphere. Each point samples
// the waves at its own position in 3D.
let surface;
function hemisphere() {
  const steps = 52, spacing = PI / (2 * steps);
  const points = [];
  for (let row = -steps; row <= steps; row++) for (let col = -steps; col <= steps; col++) {
    const distance = Math.hypot(col, row);
    if (distance > steps) continue;
    const angle = distance * spacing, r = sin(angle);
    const azimuth = Math.atan2(row, col) + 0.46;
    const fold = (sphereContour(azimuth) - SPHERE_RADIUS) * r ** 4;
    points.push({ x: r * cos(azimuth), y: r * sin(azimuth), z: cos(angle), fold });
  }
  return points;
}

// Sample the optical signal in projected coordinates, so waves can
// carry a dot from one spot to another without moving the spots.
function signal(x, y, offsets) {
  let sum = 0, weight = 0;
  for (let i = 0; i < FLOW.length; i++) {
    const dx = x - FLOW[i].x, dy = y - FLOW[i].y;
    const d = dx * dx + dy * dy;
    if (d > 0.04) continue;
    const falloff = (1 - 25 * d) ** 2;
    const w = falloff * falloff;
    sum += w * offsets[i];
    weight += w;
  }
  return sum / max(0.32, weight);
}

// A broad wave train travels from a pole towards its antipode. The other
// two sources give the ridges an irregular contour. Drift the poles much
// more slowly than the waves, so a crest is easy to follow around the ball.
function waveSources(seed) {
  let state = Math.round(seed * 4294967296 / (2 * PI));
  const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
  return [5.3, 6.7, 9].map((frequency, i) => {
    const angle = seed + i * 2.4 + random() * 1.2;
    const tilt = 2 * PI * random(), phase = 2 * PI * random();
    const drift = (i === 1 ? -1 : 1) * (0.045 + 0.045 * random());
    const speed = 1.65 + 0.45 * random(), spacing = frequency + 0.8 * random();
    return (t, orbit) => {
      const azimuth = angle + drift * t * orbit + 0.18 * sin(0.22 * t + phase);
      const elevation = (i === 0 ? 0.46 : 0.85) * sin(tilt + drift * t);
      const dx = cos(azimuth) * cos(elevation), dy = sin(azimuth) * cos(elevation), dz = sin(elevation);
      const advance = phase + speed * t + 0.4 * cos(0.37 * t + angle);
      return { dx, dy, dz, spacing, advance };
    };
  });
}

function wavePhase(source, alignment) {
  return source.spacing * Math.acos(0.992 * alignment) - source.advance;
}

function rippleAt(source, x, y, z) {
  const alignment = x * source.dx + y * source.dy + z * source.dz;
  return (0.82 + 0.24 * alignment) * sin(wavePhase(source, alignment));
}

let palette, upper, lower, waveSeed, sources;
export function drawSphere({ data, width: n }, offsets, motion, time, seed, colors = SPHERE) {
  if (palette !== colors) {
    const stops = sphereGradient(colors);
    upper = ramp(stops);
    lower = stops === sky ? ramp(ground) : upper;
    palette = colors;
  }
  const bg = parseInt(colors.background.slice(1), 16);
  const bgR = bg >> 16, bgG = (bg >> 8) & 255, bgB = bg & 255;
  new Uint32Array(data.buffer).fill(0xff000000 | bgB << 16 | bgG << 8 | bgR);

  if (seed !== waveSeed) {
    sources = waveSources(seed);
    waveSeed = seed;
  }
  const t = time * (motion === "Wave" ? 0.32 : 0.24);
  const [primary, secondary, detail] = sources.map(source => source(t, motion === "Orbit" ? 1 : 0.55));
  const zoom = n * 0.41 * (1 + (motion === "Bloom" ? 0.028 : 0.009) * sin(1.13 * t - seed));
  const turn = (motion === "Orbit" ? 0.14 : 0.045) * sin(0.65 * t + seed);
  const rc = zoom * cos(turn), rs = zoom * sin(turn);
  const center = (n - 1) / 2;
  surface ??= hemisphere();
  for (const { x, y, z, fold } of surface) {
    const alignment = x * primary.dx + y * primary.dy + z * primary.dz;
    const crest = rippleAt(secondary, x, y, z), ripple = rippleAt(detail, x, y, z);
    const phase = wavePhase(primary, alignment) + 0.46 * crest + 0.19 * ripple;
    const swell = sin(phase);
    // Taper the displacement at the rim so the reader can follow the folds.
    const wave = 0.15 * swell + 0.046 * crest + 0.022 * ripple;
    const radius = SPHERE_RADIUS + fold * (1 + 0.30 * ripple) + (0.24 + 0.76 * z * z) * wave;
    // Pull the dots together along the direction of travel at the crest,
    // then spread them apart as they fall into the trough.
    const roll = 0.084 * cos(phase) * z * z;
    const twist = (0.045 * crest - 0.023 * ripple) * z;
    const depth = radius * z + roll * (alignment * z - primary.dz);
    const projection = 1 / (1 - 0.065 * depth);
    const px = (radius * x + roll * (alignment * x - primary.dx) - twist * y) * projection;
    const py = (radius * y + roll * (alignment * y - primary.dy) + twist * x) * projection;
    const cx = center + rc * px - rs * py, cy = center + rs * px + rc * py;

    // A warm rim light and a pink reflection from below catch the crests.
    const rim = 1 - z, rim2 = rim * rim;
    const level = 0.65 * Math.abs(y) + 0.45 * rim - 0.06 + wave * 2.38 + 0.26 * z * max(0, swell) ** 2;
    const light = min(1, max(0.35 * rim2, level + 0.39 * rim2 * rim2 * rim));
    const index = Math.round(255 * light);
    const top = upper[index], bottom = lower[index];
    const mix = min(1, max(0, 0.5 + 3 * y));
    const shadow = 0.16 * max(0, -swell) * (1 - rim2 * rim);
    const lightness = min(1, 0.52 + 1.15 * light) * (1 - shadow);
    const red = top[0] + mix * (bottom[0] - top[0]) - bgR;
    const green = top[1] + mix * (bottom[1] - top[1]) - bgG;
    const blue = top[2] + mix * (bottom[2] - top[2]) - bgB;

    // Keep the signal weakest on bright crests, where flicker stands out.
    const d = signal(px, py, offsets);
    const shade = lightness * exp((0.042 + 0.043 * (1 - light)) * d);
    // Separate the dots on a bright ridge and keep the shadows readable.
    const base = 0.0023 + 0.0013 * z + 0.00025 * max(0, 1 - 2 * light);
    const size = n * base * exp(0.027 * d) + 0.55;
    dot(data, n, cx, cy, size, bgR + red * shade, bgG + green * shade, bgB + blue * shade);
  }
}

function dot(data, n, cx, cy, size, red, green, blue) {
  if (cx < size || cy < size || cx >= n - size || cy >= n - size) return;
  for (let j = Math.ceil(cy - size); j <= cy + size; j++) {
    const dy = (j - cy) ** 2;
    for (let i = Math.ceil(cx - size); i <= cx + size; i++) {
      const dist = (i - cx) ** 2 + dy;
      if (dist >= size * size) continue;
      const alpha = min(1, (size - sqrt(dist)) / 1.1);
      const k = 4 * (j * n + i);
      data[k] += (red - data[k]) * alpha;
      data[k + 1] += (green - data[k + 1]) * alpha;
      data[k + 2] += (blue - data[k + 2]) * alpha;
    }
  }
}
