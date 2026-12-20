// Nova renderer: a slowly turning ring code (finder ring + 3 rings of arcs)
// around a gently deforming sphere of glowing dots. Only the arcs carry
// data; the sphere, the turning and the flowing colours are decoration.
// Geometry is computed without any DOM, so tests can rasterise the frames.

import { ARC_FILL, BLOB_R, SPIN, DATA_R, DATA_RINGS, DATA_W, FINDER_W, NOTCH, NOTCH_AT, SEGMENTS, encodeBits } from "./codec.js";

const CYAN = [0, 205, 255];
const VIOLET = [178, 24, 255];
const SWAP_MS = 600; // cross-fade when the token changes
const TAU = 2 * Math.PI;

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function sphere(rows) {
  const pts = [];
  for (let r = 0; r < rows; r++) {
    const lat = -Math.PI / 2 + ((r + 0.5) / rows) * Math.PI;
    const n = Math.max(6, Math.round(rows * 2 * Math.cos(lat)));
    for (let k = 0; k < n; k++) {
      const lon = ((k + (r % 2) * 0.5) / n) * TAU;
      pts.push(Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon));
    }
  }
  return Float32Array.from(pts);
}

/** Dots along the rings: [angle, radius, ring (-1 = finder), segment]. */
function ringDots(size, scale) {
  const out = [];
  const pitch = (size * 0.0105) / scale; // dot spacing as a fraction of the finder radius
  const lay = (r, w, ring, from, to, seg, dense = 1) => {
    const rows = Math.max(2, Math.round((w / pitch) * dense));
    for (let q = 0; q < rows; q++) {
      const rr = r - w / 2 + ((q + 0.5) / rows) * w;
      const n = Math.max(2, Math.round(((to - from) * rr * dense) / pitch));
      for (let i = 0; i <= n; i++) out.push([from + ((to - from) * i) / n, rr, ring, seg]);
    }
  };
  // The finder ring is laid twice as dense so it reads as one solid line.
  lay(1, FINDER_W, -1, NOTCH_AT + NOTCH / 2, NOTCH_AT + TAU - NOTCH / 2, -1, 2);
  for (let k = 0; k < DATA_RINGS; k++) {
    for (let j = 0; j < SEGMENTS; j++) {
      const a0 = NOTCH_AT + (j * TAU) / SEGMENTS;
      const pad = ((1 - ARC_FILL) / 2) * (TAU / SEGMENTS);
      lay(DATA_R[k], DATA_W, k, a0 + pad, a0 + TAU / SEGMENTS - pad, j);
    }
  }
  return out;
}

export class NovaBlob {
  constructor({ size = 720, rows = 46 } = {}) {
    this.size = size;
    this.scale = size * 0.42; // finder ring radius in px (leaves a dark margin)
    this.base = sphere(rows);
    this.rings = ringDots(size, this.scale);
    const n = this.base.length / 3 + this.rings.length;
    this.sphereCount = this.base.length / 3;
    this.count = n;
    this.x = new Float32Array(n);
    this.y = new Float32Array(n);
    this.r = new Float32Array(n);
    this.a = new Float32Array(n);
    this.rgb = new Uint8Array(n * 3);
    this.bits = null;
    this.prevBits = null;
    this.swapAt = -Infinity;
    this.clock = 0;
  }

  setToken(token) {
    this.prevBits = this.bits;
    this.bits = token ? encodeBits(token) : null;
    this.swapAt = this.clock;
  }

  /** Lay out every dot for time `t` (ms). */
  frame(t) {
    this.clock = t;
    const s = t / 1000;
    const { base, x, y, r, a, rgb, size, scale } = this;
    const cx = size / 2, cy = size / 2;
    const hue = (ang) => 0.5 + 0.5 * Math.sin(ang * 2 + s * 0.35);
    const put = (i, px, py, rad, alpha, mix) => {
      x[i] = px;
      y[i] = py;
      r[i] = rad;
      a[i] = alpha;
      rgb[i * 3] = CYAN[0] + (VIOLET[0] - CYAN[0]) * mix;
      rgb[i * 3 + 1] = CYAN[1] + (VIOLET[1] - CYAN[1]) * mix;
      rgb[i * 3 + 2] = CYAN[2] + (VIOLET[2] - CYAN[2]) * mix;
    };

    // Decorative sphere: slow folds and a slow turn, kept inside BLOB_R.
    const ry = s * 0.18, rx = 0.3 * Math.sin(s * 0.11);
    const cY = Math.cos(ry), sY = Math.sin(ry), cX = Math.cos(rx), sX = Math.sin(rx);
    const R = scale * BLOB_R * 0.8;
    for (let i = 0, j = 0; i < this.sphereCount; i++, j += 3) {
      const px = base[j], py = base[j + 1], pz = base[j + 2];
      const f =
        0.12 * Math.sin(3.1 * px + 2.3 * py + 0.55 * s) +
        0.08 * Math.sin(4.3 * py - 3.7 * pz - 0.7 * s + 1.7) +
        0.05 * Math.sin(6.1 * pz + 5.3 * px + 0.45 * s + 4.1);
      let qx = px * (1 + f), qy = py * (1 + f), qz = pz * (1 + f);
      let tx = qx * cY + qz * sY;
      let tz = -qx * sY + qz * cY;
      qx = tx;
      qz = tz;
      const ty = qy * cX - qz * sX;
      tz = qy * sX + qz * cX;
      qy = ty;
      qz = tz;
      const persp = 3.4 / (3.4 - qz);
      const facing = qz / Math.hypot(qx, qy, qz);
      const alpha = (0.18 + 0.82 * smooth(-0.35, 0.75, facing)) * (0.8 + 0.2 * Math.sin(f * 9 + s * 0.8));
      const rim = 0.85 * (1 - smooth(0, 0.4, Math.abs(facing)));
      put(i, cx + qx * persp * R, cy + qy * persp * R, size * 0.0017 * persp, Math.max(alpha, rim) * 0.85, hue(Math.atan2(qy, qx)));
    }

    // Rings: turn slowly as one piece. Arcs fade in or out when the token changes.
    const spin = s * SPIN;
    const swap = smooth(0, SWAP_MS, t - this.swapAt);
    const dot = size * 0.0032;
    for (let k = 0; k < this.rings.length; k++) {
      const [ang, rad, ring, seg] = this.rings[k];
      let alpha = 1;
      if (ring >= 0) {
        const bit = this.bits ? this.bits[ring * SEGMENTS + seg] : 0;
        const was = this.prevBits ? this.prevBits[ring * SEGMENTS + seg] : 0;
        alpha = was + (bit - was) * swap;
      }
      const g = ang + spin;
      const shimmer = 0.88 + 0.12 * Math.sin(ang * 7 - s * 1.3 + rad * 9);
      put(this.sphereCount + k, cx + Math.cos(g) * rad * scale, cy + Math.sin(g) * rad * scale, dot, alpha * shimmer, hue(g));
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
      ctx.fillStyle = `rgba(${rgb[j]},${rgb[j + 1]},${rgb[j + 2]},${al.toFixed(3)})`;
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
      ctx.globalAlpha = 0.8;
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
