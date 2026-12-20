// Motion-defined QR rendering for the browser.
//
// Same idea as motion_qr/dots.py and motion_qr/encoder.py: two full-frame
// random-dot layers with identical density, one moving up (figure = dark
// modules) and one moving down (ground). A frame shows figure dots whose
// centre is inside the QR mask and ground dots whose centre is outside it.
// Any single frame is uniform noise; the code only exists in the motion.

import qrcode from "../vendor/qrcode.mjs";

export const DEFAULTS = Object.freeze({
  size: 720, // canvas side in pixels
  dotSize: 6, // larger than the Python default so a phone camera resolves the dots
  density: 0.12, // fraction of the area covered by dots
  speed: 4, // pixels per step
  lifetime: 20, // steps before a dot respawns somewhere random
  border: 4, // quiet zone in modules
  maxVersion: 3,
});

/** QR module matrix (true = dark) with a quiet zone, at error correction H. */
export function qrMatrix(payload, border = DEFAULTS.border, maxVersion = DEFAULTS.maxVersion) {
  const qr = qrcode(0, "H");
  qr.addData(payload, "Byte");
  qr.make();
  const n = qr.getModuleCount();
  const version = (n - 17) / 4;
  if (version > maxVersion) {
    throw new Error(`payload needs QR version ${version}, more than ${maxVersion}`);
  }
  const side = n + 2 * border;
  const m = [];
  for (let r = 0; r < side; r++) {
    const row = [];
    for (let c = 0; c < side; c++) {
      const rr = r - border;
      const cc = c - border;
      row.push(rr >= 0 && cc >= 0 && rr < n && cc < n && qr.isDark(rr, cc));
    }
    m.push(row);
  }
  return m;
}

/** Nearest-neighbour upscale of a module matrix to a size x size byte mask. */
export function matrixToMask(matrix, size) {
  const n = matrix.length;
  const mask = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    const row = matrix[Math.min(n - 1, Math.floor((y * n) / size))];
    for (let x = 0; x < size; x++) {
      mask[y * size + x] = row[Math.min(n - 1, Math.floor((x * n) / size))] ? 1 : 0;
    }
  }
  return mask;
}

class DotLayer {
  constructor(size, count, vy, lifetime) {
    this.size = size;
    this.vy = vy;
    this.lifetime = lifetime;
    this.x = new Float32Array(count);
    this.y = new Float32Array(count);
    this.age = new Uint16Array(count);
    for (let i = 0; i < count; i++) {
      this.x[i] = Math.random() * size;
      this.y[i] = Math.random() * size;
      // Staggered ages so respawns are spread out instead of flickering at once.
      this.age[i] = lifetime > 0 ? Math.floor(Math.random() * lifetime) : 0;
    }
  }

  step() {
    const { size, vy, lifetime } = this;
    for (let i = 0; i < this.x.length; i++) {
      let y = (this.y[i] + vy) % size;
      if (y < 0) y += size;
      this.y[i] = y;
      if (lifetime > 0 && ++this.age[i] >= lifetime) {
        this.x[i] = Math.random() * size;
        this.y[i] = Math.random() * size;
        this.age[i] = 0;
      }
    }
  }
}

/** Persistent dot field; the payload can change between frames without a jump. */
export class MotionField {
  constructor(payload, options = {}) {
    this.opt = { ...DEFAULTS, ...options };
    const { size, dotSize, density, speed, lifetime } = this.opt;
    const count = Math.max(1, Math.round((density * size * size) / (dotSize * dotSize)));
    this.figure = new DotLayer(size, count, -speed, lifetime);
    this.ground = new DotLayer(size, count, speed, lifetime);
    this.setPayload(payload);
  }

  setPayload(payload) {
    this.payload = payload;
    this.mask = matrixToMask(qrMatrix(payload, this.opt.border, this.opt.maxVersion), this.opt.size);
  }

  step() {
    this.figure.step();
    this.ground.step();
  }

  /** Draw the current frame (white dots on black) into an RGBA buffer of size x size. */
  render(rgba) {
    const { size, dotSize } = this.opt;
    const n = size * size;
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      rgba[o] = rgba[o + 1] = rgba[o + 2] = 0;
      rgba[o + 3] = 255;
    }
    const half = dotSize >> 1;
    const draw = (layer, inside) => {
      for (let i = 0; i < layer.x.length; i++) {
        const cx = Math.round(layer.x[i]);
        const cy = Math.round(layer.y[i]);
        // Select whole dots by their centre: clipping by the mask would leave
        // half-dots that outline the modules in a still frame.
        const hit = this.mask[(cy % size) * size + (cx % size)] === 1;
        if (hit !== inside) continue;
        for (let dy = -half; dy < dotSize - half; dy++) {
          const yy = (((cy + dy) % size) + size) % size;
          for (let dx = -half; dx < dotSize - half; dx++) {
            const xx = (((cx + dx) % size) + size) % size;
            const o = (yy * size + xx) * 4;
            rgba[o] = rgba[o + 1] = rgba[o + 2] = 255;
          }
        }
      }
    };
    draw(this.figure, true);
    draw(this.ground, false);
  }
}
