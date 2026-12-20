// Animated light fields are independent of the QR mask. The two dot layers
// share the same sprites and colours, so only their vertical motion carries data.
export const STYLES = ["classic", "aurora", "warp", "ripple", "circuit"];

const TAU = 2 * Math.PI;
const { sin, cos, exp, abs, hypot } = Math;
const fract = (x) => x - Math.floor(x);
const hash = (i) => fract(sin(i * 73.759 + 25.63) * 4568.73);
const clamp = (v) => Math.max(0, Math.min(1, v));

// Each palette runs from the darkest background to the brightest light.
// Spark colours stay bright even in the shadows for the grayscale camera.
const palettes = {
  aurora: ["040922", "18184e", "4934a1", "255bc1", "098faf", "26e8be"],
  warp: ["070315", "1a0739", "49117d", "9127cd", "fb429d", "ffc9ff"],
  ripple: ["0e0418", "300620", "610b27", "97152b", "db2522", "ff491a"],
  circuit: ["010911", "021822", "043122", "015c44", "039e59", "5cdc51"],
};
const sparks = {
  aurora: ["9eabff", "79eaff", "76ffdb", "f1ffff"],
  warp: ["997aff", "f583ee", "dcc4ff", "fff3ff"],
  ripple: ["ffa64d", "ffba56", "ffdd94", "fffbe6"],
  circuit: ["28de94", "50ff7d", "caff44", "edffcf"],
};

function palette(colors) {
  const stops = colors.map((hex) => hex.match(/../g).map((s) => parseInt(s, 16)));
  return Array.from({ length: 256 }, (_, i) => {
    const u = i * (stops.length - 1) / 255;
    const j = Math.min(stops.length - 2, Math.floor(u));
    return stops[j].map((v, k) => Math.round(v + (stops[j + 1][k] - v) * (u - j)));
  });
}

// Geometry that doesn't change between frames is cached at a lower resolution.
// Only the lighting uses this grid. Particle edges stay at full canvas resolution.
function makeLight(style, n) {
  const a = new Float32Array(n * n);
  const b = new Float32Array(n * n);
  for (let i = 0; i < a.length; i++) {
    const x = (i % n + 0.5) / n - 0.5;
    const y = (Math.floor(i / n) + 0.5) / n - 0.5;
    if (style === "warp") {
      const angle = Math.atan2(y, x);
      a[i] = hypot(x, y);
      b[i] = angle + 0.003 * sin(53 * angle);
    } else if (style === "ripple") {
      const angle = Math.atan2(y, x);
      a[i] = hypot(x, y) * (1 + 0.036 * sin(5 * angle));
      b[i] = angle;
    }
  }

  if (style === "warp") return (i, x, y, t) => {
    const r = a[i], angle = b[i] + 0.44 * r - t * 0.035;
    const ray = sin(35 * angle) * sin(61 * angle) + 0.6 * cos(92 * angle);
    const pulse = 0.5 + 0.5 * sin(22 * r - 4 * t + 6 * angle);
    return clamp(r * 3) * (0.18 + (0.5 + ray * 0.32) ** 4 * (0.15 + 0.35 * pulse));
  };
  if (style === "ripple") return (i, x, y, t) => {
    const r = a[i], angle = b[i];
    const wave = 57 * r - 1.8 * t + 0.42 * sin(8 * angle + t + 19 * r)
      + 0.8 * sin(4 * angle - 2 * t + r * 14);
    const rim = 0.5 + 0.5 * cos(wave);
    const gleam = 0.5 + 0.5 * cos(3 * angle - t + 9 * r);
    return clamp(r * 14) * (0.04 + 0.25 * rim + (0.12 + 0.4 * gleam) * rim ** 6);
  };
  if (style === "circuit") {
    const lanes = Array.from({ length: 56 }, (_, k) => [hash(k), hash(k + 56)]);
    return (i, x, y, t) => {
      const k = Math.floor(x * lanes.length);
      const [offset, rate] = lanes[k];
      const v = y - (0.05 + 0.09 * rate) * t;
      const tail = fract(offset - v);
      const pixel = Math.floor(fract(x * lanes.length) * 5);
      const row = Math.floor(y * 200);
      const lit = hash(13 * row + k * 775 + pixel) > 0.54 && pixel !== 4 && row % 7 !== 0;
      return (lit ? 0.63 : 0.14) * exp(-tail * 5) + 0.07 * rate;
    };
  }
  // Two curtains fold independently. A narrow luminous edge drops into a
  // broader, softly shaded trail on one side of each curve.
  return (i, x, y, t) => {
    const u = x + 0.13 * y;
    const d = y - 0.51 - 0.22 * sin(6 * u + t) - 0.085 * sin(13 * u - 1.3 * t);
    const e = y - 0.54 - 0.23 * cos(7 * u - 0.8 * t) + 0.09 * cos(12 * u + t);
    const veil = 0.93 + 0.07 * sin(173 * u + 6 * sin(18 * u + t));
    return veil * (0.83 * exp(-abs(d) * (d > 0 ? 28 : 6)) + 0.58 * exp(-abs(e) * (e < 0 ? 38 : 7)));
  };
}

// Precompute soft-edged particle stamps instead of drawing thousands of
// individual paths. The warp streaks point away from the vanishing point.
function stamp(style, size, variant) {
  const pixels = [];
  const extent = Math.ceil(size * (style === "warp" ? 3.2 : 1.5));
  const angle = variant * TAU / 64;
  for (let dy = -extent; dy <= extent; dy++) {
    for (let dx = -extent; dx <= extent; dx++) {
      const x = dx / size, y = dy / size;
      const r = hypot(x, y);
      let alpha;
      if (style === "aurora") {
        alpha = clamp(3.2 - 6 * r) + 0.4 * exp(-2.4 * r * r);
      } else if (style === "warp") {
        const u = x * cos(angle) + y * sin(angle);
        const v = y * cos(angle) - x * sin(angle);
        const trail = 0.5 * clamp(2.1 - 6 * abs(v)) * clamp(1 + u / 2.6) * clamp(-u * 3);
        alpha = clamp(3.5 - 6 * r) + trail;
      } else if (style === "ripple") {
        alpha = clamp(3.4 - 5 * (abs(x) + abs(y))) + 0.28 * exp(-7 * abs(x * y) - r);
      } else {
        alpha = abs(x) < 0.36 && abs(y) < 0.6 ? 1 : 0;
        if (variant && abs(x) < 0.22 && y < -0.76 && y > -1.4) alpha = 0.3;
      }
      if (alpha > 0.025) pixels.push({ dx, dy, alpha: clamp(alpha) });
    }
  }
  return pixels;
}

export class Lighting {
  constructor(style, size, dotSize) {
    this.style = style;
    this.size = size;
    this.n = Math.min(240, size);
    this.light = makeLight(style, this.n);
    this.levels = new Uint8Array(this.n ** 2);
    this.colors = palette(palettes[style]);
    this.inks = palette(sparks[style]);
    const variants = style === "warp" ? 64 : 2;
    this.stamps = Array.from({ length: variants }, (_, k) =>
      stamp(style, dotSize * (variants === 2 && k === 0 ? 0.88 : 1), k));
    this.index = Uint16Array.from({ length: size }, (_, i) => Math.floor(i * this.n / size));
  }

  paint(rgba, t) {
    const { size, n, levels, index, colors } = this;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const i = y * n + x;
        levels[i] = 255 * clamp(this.light(i, (x + 0.5) / n, (y + 0.5) / n, t));
      }
    }
    for (let y = 0, o = 0; y < size; y++) {
      const row = index[y] * n;
      for (let x = 0; x < size; x++, o += 4) {
        const rgb = colors[levels[row + index[x]]];
        rgba[o] = rgb[0];
        rgba[o + 1] = rgb[1];
        rgba[o + 2] = rgb[2];
        rgba[o + 3] = 255;
      }
    }
  }

  particle(rgba, cx, cy, i) {
    const { style, size, index, levels, n } = this;
    const level = levels[index[cy % size] * n + index[cx % size]];
    const ink = this.inks[Math.min(255, Math.round(level * 0.8) + (i * 53 % 151))];
    const variant = style === "warp"
      ? Math.round(Math.atan2(cy - size / 2, cx - size / 2) * 64 / TAU + 64) % 64
      : i % 2;
    for (const { dx, dy, alpha } of this.stamps[variant]) {
      const o = (((cy + dy + size) % size) * size + (cx + dx + size) % size) * 4;
      for (let c = 0; c < 3; c++) {
        rgba[o + c] += alpha * (ink[c] - rgba[o + c]);
      }
    }
  }
}
