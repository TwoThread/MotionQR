// Nova renderer: a deforming sphere of glowing dots whose colours carry the
// code. Geometry is computed here without any DOM, so the same frames can be
// drawn on a canvas in the browser or rasterised in tests.

import { BINS, binOf, shape } from "./shape.js";
import { CYCLE_MS, RINGS, RING_SPLIT, SECTORS, SYMBOL_MS, SYMBOLS, cellValue, encodeSymbols } from "./codec.js";

export const COLORS = {
  zero: [24, 206, 255], // cyan
  one: [170, 70, 255], // violet
  marker: [236, 242, 255], // white
};
const FADE = 0.3; // fraction of a symbol spent cross-fading from the last one
const SPIN = 0.32; // rad/s the code pattern turns around the centre

function sphere(rows) {
  const pts = [];
  for (let r = 0; r < rows; r++) {
    const lat = -Math.PI / 2 + ((r + 0.5) / rows) * Math.PI;
    const n = Math.max(6, Math.round(rows * 2 * Math.cos(lat)));
    for (let k = 0; k < n; k++) {
      const lon = ((k + (r % 2) * 0.5) / n) * Math.PI * 2;
      pts.push(Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon));
    }
  }
  return Float32Array.from(pts);
}

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export class NovaBlob {
  constructor({ size = 720, rows = 84, radius = 0.32 } = {}) {
    this.size = size;
    this.radius = radius * size;
    this.base = sphere(rows);
    const n = this.base.length / 3;
    this.count = n;
    this.x = new Float32Array(n);
    this.y = new Float32Array(n);
    this.r = new Float32Array(n); // dot radius in px
    this.a = new Float32Array(n); // brightness 0..1
    this.rgb = new Uint8Array(n * 3);
    this.symbols = null;
  }

  setToken(token) {
    this.symbols = token ? encodeSymbols(token) : null;
  }

  /** Lay out every dot for time `t` (ms). */
  frame(t) {
    const s = t / 1000;
    const { base, x, y, r, a, size } = this;
    const ry = s * 0.35;
    const rx = 0.35 * Math.sin(s * 0.23);
    const cy = Math.cos(ry), sy = Math.sin(ry), cx = Math.cos(rx), sx = Math.sin(rx);
    const D = 3.4;
    const half = size / 2;
    for (let i = 0, j = 0; i < this.count; i++, j += 3) {
      const px = base[j], py = base[j + 1], pz = base[j + 2];
      // Layered travelling waves fold the surface like cloth.
      const f =
        0.17 * Math.sin(3.1 * px + 2.3 * py + 1.1 * s) +
        0.12 * Math.sin(4.3 * py - 3.7 * pz - 1.4 * s + 1.7) +
        0.08 * Math.sin(6.1 * pz + 5.3 * px + 0.9 * s + 4.1) +
        0.05 * Math.sin(9.0 * px - 7.0 * py + 2.1 * s);
      const k = 1 + f;
      let qx = px * k, qy = py * k, qz = pz * k;
      // Rotate around Y, then X.
      let tx = qx * cy + qz * sy;
      let tz = -qx * sy + qz * cy;
      qx = tx;
      qz = tz;
      const ty = qy * cx - qz * sx;
      tz = qy * sx + qz * cx;
      qy = ty;
      qz = tz;
      const persp = D / (D - qz);
      x[i] = half + qx * persp * this.radius;
      y[i] = half + qy * persp * this.radius;
      const facing = qz / Math.hypot(qx, qy, qz);
      const shimmer = 0.72 + 0.28 * Math.sin(f * 14 + s * 1.7 + px * 3);
      const body = (0.16 + 0.84 * smooth(-0.35, 0.75, facing)) * shimmer * (1 + 0.5 * f);
      // Rim light: dots on the outline always glow, which keeps the outline
      // (and so the code's centre) easy to find for the reader.
      const rim = 0.95 * (1 - smooth(0, 0.4, Math.abs(facing)));
      a[i] = Math.max(body, rim);
      r[i] = (0.0019 * size) * persp * (0.7 + 0.5 * smooth(-0.2, 0.9, facing));
    }
    this.paint(t);
  }

  /** Colour every dot by the code cell under it. */
  paint(t) {
    const { x, y, a, rgb, count } = this;
    // Centre and outline of the visible dots, measured exactly as the reader does.
    const xs = this.vx || (this.vx = new Float32Array(count));
    const ys = this.vy || (this.vy = new Float32Array(count));
    let m = 0;
    for (let i = 0; i < count; i++) {
      if (a[i] < 0.3) continue;
      xs[m] = x[i];
      ys[m++] = y[i];
    }
    const { cx: mx, cy: my, sil } = shape(xs, ys, m);
    this.cx = mx;
    this.cy = my;
    this.sil = sil;

    const phase = (t / 1000) * SPIN;
    const inCycle = ((t % CYCLE_MS) + CYCLE_MS) % CYCLE_MS;
    const sym = Math.floor(inCycle / SYMBOL_MS);
    const prev = (sym + SYMBOLS - 1) % SYMBOLS;
    const fade = smooth(0, FADE, (inCycle - sym * SYMBOL_MS) / SYMBOL_MS);
    const syms = this.symbols;
    const colorOf = (symIdx, sector, ring) => {
      if (!syms) return COLORS.zero;
      const v = cellValue(symIdx, syms[symIdx], sector, ring);
      return v === "marker" ? COLORS.marker : v ? COLORS.one : COLORS.zero;
    };
    const cell = (sector, ring) => {
      const c1 = colorOf(sym, sector, ring);
      if (fade >= 1) return c1;
      const c0 = colorOf(prev, sector, ring);
      return [0, 1, 2].map((k) => c0[k] + (c1[k] - c0[k]) * fade);
    };
    // Cache the 32 cell colours for this frame.
    const cells = [];
    for (let sct = 0; sct < SECTORS; sct++) for (let ring = 0; ring < RINGS; ring++) cells.push(cell(sct, ring));
    const TAU = 2 * Math.PI;
    for (let i = 0, j = 0; i < count; i++, j += 3) {
      const dx = x[i] - mx, dy = y[i] - my;
      const ang = Math.atan2(dy, dx);
      const b = binOf(dx, dy);
      const rho = Math.hypot(dx, dy) / Math.max(1, sil[b]);
      let u = ((((ang - phase) / TAU) * SECTORS) % SECTORS + SECTORS) % SECTORS;
      // Sector centres sit at integer u, so shift by half a sector.
      u = (u + 0.5) % SECTORS;
      const s0 = Math.floor(u);
      const fr = u - s0;
      const ring = rho < RING_SPLIT ? 0 : 1;
      const ringW = 1 - smooth(0, 0.07, Math.abs(rho - RING_SPLIT));
      const mixRing = (sct) => {
        const own = cells[sct * RINGS + ring];
        if (ringW <= 0) return own;
        const other = cells[sct * RINGS + (1 - ring)];
        const w = ringW * 0.5;
        return [own[0] + (other[0] - own[0]) * w, own[1] + (other[1] - own[1]) * w, own[2] + (other[2] - own[2]) * w];
      };
      let c = mixRing(s0);
      // Soften sector edges into gradients.
      const edge = fr < 0.5 ? fr : 1 - fr;
      if (edge < 0.18) {
        const nb = fr < 0.5 ? (s0 + SECTORS - 1) % SECTORS : (s0 + 1) % SECTORS;
        const o = mixRing(nb);
        const w = 0.5 * (1 - smooth(0, 0.18, edge));
        c = [c[0] + (o[0] - c[0]) * w, c[1] + (o[1] - c[1]) * w, c[2] + (o[2] - c[2]) * w];
      }
      rgb[j] = c[0];
      rgb[j + 1] = c[1];
      rgb[j + 2] = c[2];
    }
  }

  /** Draw the current frame on a 2D canvas context. */
  draw(ctx, glow) {
    const { size, count, x, y, r, a, rgb } = this;
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, size, size);
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0, j = 0; i < count; i++, j += 3) {
      const al = Math.min(1, a[i]);
      if (al < 0.03) continue;
      ctx.fillStyle = `rgba(${rgb[j] | 0},${rgb[j + 1] | 0},${rgb[j + 2] | 0},${al.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x[i], y[i], r[i], 0, 6.2832);
      ctx.fill();
    }
    if (glow) {
      const g = glow.getContext("2d");
      g.globalCompositeOperation = "source-over";
      g.clearRect(0, 0, glow.width, glow.height);
      g.filter = `blur(${Math.round(glow.width / 90)}px)`;
      g.drawImage(ctx.canvas, 0, 0, glow.width, glow.height);
      g.filter = "none";
      ctx.globalAlpha = 0.9;
      ctx.drawImage(glow, 0, 0, size, size);
      ctx.globalAlpha = 1;
    }
    ctx.globalCompositeOperation = "source-over";
  }

  /** Software rasteriser for tests: additive round dots into RGBA bytes. */
  rasterize(out) {
    const { size, count, x, y, r, a, rgb } = this;
    out.fill(0);
    for (let i = 3; i < out.length; i += 4) out[i] = 255;
    for (let i = 0, j = 0; i < count; i++, j += 3) {
      const al = Math.min(1, a[i]);
      if (al < 0.03) continue;
      const rad = Math.max(0.8, r[i]);
      const x0 = Math.max(0, Math.floor(x[i] - rad)), x1 = Math.min(size - 1, Math.ceil(x[i] + rad));
      const y0 = Math.max(0, Math.floor(y[i] - rad)), y1 = Math.min(size - 1, Math.ceil(y[i] + rad));
      for (let py = y0; py <= y1; py++) {
        for (let px = x0; px <= x1; px++) {
          const d = Math.hypot(px + 0.5 - x[i], py + 0.5 - y[i]);
          const cov = Math.min(1, Math.max(0, rad + 0.5 - d)) * al;
          if (cov <= 0) continue;
          const o = (py * size + px) * 4;
          out[o] = Math.min(255, out[o] + rgb[j] * cov);
          out[o + 1] = Math.min(255, out[o + 1] + rgb[j + 1] * cov);
          out[o + 2] = Math.min(255, out[o + 2] + rgb[j + 2] * cov);
        }
      }
    }
  }
}
