// Motion-defined QR decoder for the browser: camera frames -> motion -> QR.
//
// For every pixel we ask "did the dots here move up or down since the last
// frame?" by vertical block matching: the frame is compared with the previous
// one shifted by -D..+D pixels, the squared differences are summed over a
// small window, and the best upward shift is compared with the best downward
// shift. Upward motion is the figure (dark modules). One frame pair is noisy,
// so the signal is accumulated over frames with an exponential decay, which
// lets the estimate follow a hand-held phone. Static areas (the room around
// the screen) match best at shift 0 and get near-zero weight.

export const DECODER_DEFAULTS = Object.freeze({
  size: 400, // processing resolution (square)
  maxShift: 4, // largest per-frame displacement searched, in pixels
  window: 3, // block-matching window side (small: module edges stay sharp)
  decay: 0.95, // per-frame decay of the accumulated motion (~20-frame memory)
  thresholds: [0.05, 0.15], // binary cut-offs (fractions of the strong-motion level) tried after the grey image
});

function boxBlur3(src, dst, n) {
  // Separable 3x3 mean; smooths dots so sub-pixel motion still registers.
  const tmp = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    const r = y * n;
    for (let x = 0; x < n; x++) {
      const a = src[r + Math.max(0, x - 1)];
      const b = src[r + x];
      const c = src[r + Math.min(n - 1, x + 1)];
      tmp[r + x] = (a + b + c) / 3;
    }
  }
  for (let y = 0; y < n; y++) {
    const up = Math.max(0, y - 1) * n;
    const mid = y * n;
    const dn = Math.min(n - 1, y + 1) * n;
    for (let x = 0; x < n; x++) dst[mid + x] = (tmp[up + x] + tmp[mid + x] + tmp[dn + x]) / 3;
  }
}

function boxSum(src, dst, n, w, tmp) {
  // Window sum with clamped edges via running sums (O(1) per pixel).
  const h = w >> 1;
  for (let y = 0; y < n; y++) {
    const r = y * n;
    let s = 0;
    for (let k = -h; k <= h; k++) s += src[r + Math.min(n - 1, Math.max(0, k))];
    for (let x = 0; x < n; x++) {
      tmp[r + x] = s;
      s += src[r + Math.min(n - 1, x + h + 1)] - src[r + Math.max(0, x - h)];
    }
  }
  for (let x = 0; x < n; x++) {
    let s = 0;
    for (let k = -h; k <= h; k++) s += tmp[Math.min(n - 1, Math.max(0, k)) * n + x];
    for (let y = 0; y < n; y++) {
      dst[y * n + x] = s;
      s += tmp[Math.min(n - 1, y + h + 1) * n + x] - tmp[Math.max(0, y - h) * n + x];
    }
  }
}

export class MotionDecoder {
  constructor(jsQR, options = {}) {
    this.jsQR = jsQR;
    this.opt = { ...DECODER_DEFAULTS, ...options };
    const n = this.opt.size;
    this.n = n;
    this.prev = null;
    this.cur = new Float32Array(n * n);
    this.acc = new Float32Array(n * n);
    this._diff = new Float32Array(n * n);
    this._tmp = new Float32Array(n * n);
    this._sums = [];
    for (let d = -this.opt.maxShift; d <= this.opt.maxShift; d++) this._sums.push(new Float32Array(n * n));
    this.pairs = 0;
  }

  reset() {
    this.prev = null;
    this.acc.fill(0);
    this.pairs = 0;
  }

  /** Add a grayscale frame (Uint8Array or similar, size x size). */
  push(gray) {
    const n = this.n;
    const cur = new Float32Array(n * n);
    boxBlur3(gray, cur, n);
    if (this.prev) {
      this._accumulate(alignHorizontally(this.prev, cur, n), cur);
      this.pairs++;
    }
    this.prev = cur;
  }

  _accumulate(prev, cur) {
    const { n, opt } = this;
    const D = opt.maxShift;
    for (let d = -D; d <= D; d++) {
      // Content moved by d (positive = down) means cur(y) ~ prev(y - d).
      const diff = this._diff;
      for (let y = 0; y < n; y++) {
        const ys = Math.min(n - 1, Math.max(0, y - d)) * n;
        const r = y * n;
        for (let x = 0; x < n; x++) {
          const e = cur[r + x] - prev[ys + x];
          diff[r + x] = e * e;
        }
      }
      boxSum(diff, this._sums[d + D], n, opt.window, this._tmp);
    }
    const acc = this.acc;
    const decay = opt.decay;
    const s0 = this._sums[D];
    for (let i = 0; i < n * n; i++) {
      let up = Infinity;
      let down = Infinity;
      for (let k = 0; k < D; k++) up = Math.min(up, this._sums[k][i]);
      for (let k = D + 1; k <= 2 * D; k++) down = Math.min(down, this._sums[k][i]);
      const best = Math.min(up, down);
      const still = s0[i];
      // Confidence: how much better the best moving match is than "no motion".
      const conf = still > 1e-3 ? Math.max(0, 1 - best / still) : 0;
      const sign = (up - down) / (up + down + 1e-3); // negative = moved up
      acc[i] = acc[i] * decay + sign * conf;
    }
  }

  _smooth() {
    const n = this.n;
    const smooth = new Float32Array(n * n);
    boxBlur3(this.acc, smooth, n);
    return { smooth, strong: percentileAbs(smooth, 0.99) || 1 };
  }

  /**
   * Motion rendered as an image: upward motion dark, downward light, still
   * areas mid-grey. With `threshold` the image is binarised (0 or 255) at
   * `-threshold * strong`; without it the grey levels are kept so jsQR's own
   * adaptive binariser can choose.
   */
  image(threshold = null, s = this._smooth()) {
    const n = this.n;
    const out = new Uint8ClampedArray(n * n);
    const { smooth, strong } = s;
    if (threshold === null) {
      for (let i = 0; i < n * n; i++) out[i] = 128 + (127 * smooth[i]) / strong;
    } else {
      const cut = -threshold * strong;
      for (let i = 0; i < n * n; i++) out[i] = smooth[i] < cut ? 0 : 255;
    }
    return out;
  }

  /** Try to read a QR code from the accumulated motion. Returns {text, image} or null. */
  decode() {
    if (this.pairs < 3) return null;
    const n = this.n;
    const s = this._smooth();
    let first = null;
    for (const t of [null, ...this.opt.thresholds]) {
      const img = this.image(t, s);
      first ??= img;
      const rgba = new Uint8ClampedArray(n * n * 4);
      for (let i = 0; i < n * n; i++) {
        const o = i * 4;
        rgba[o] = rgba[o + 1] = rgba[o + 2] = img[i];
        rgba[o + 3] = 255;
      }
      const res = this.jsQR(rgba, n, n, { inversionAttempts: "dontInvert" });
      if (res && res.data) return { text: res.data, image: img, location: res.location };
    }
    return { text: null, image: first };
  }
}

/**
 * Undo camera shake sideways. The dots only ever move vertically, so any
 * horizontal displacement between frames is the camera. Column sums are
 * nearly unaffected by vertical dot motion, so matching the column profiles
 * gives the shift; `prev` is resampled to line up with `cur`.
 */
function alignHorizontally(prev, cur, n, maxShift = 6) {
  const pp = new Float32Array(n);
  const pc = new Float32Array(n);
  for (let y = 0; y < n; y++) {
    const r = y * n;
    for (let x = 0; x < n; x++) {
      pp[x] += prev[r + x];
      pc[x] += cur[r + x];
    }
  }
  const cost = (dx) => {
    let s = 0;
    for (let x = maxShift; x < n - maxShift; x++) {
      const e = pc[x] - pp[x - dx];
      s += e * e;
    }
    return s;
  };
  let best = 0;
  let bestCost = Infinity;
  for (let dx = -maxShift; dx <= maxShift; dx++) {
    const c = cost(dx);
    if (c < bestCost) {
      bestCost = c;
      best = dx;
    }
  }
  // Whole pixels only: resampling just one of the two frames would blur it
  // and bias the block matching more than a sub-pixel residual does.
  // Require a clear win over "no shift": dots crossing module edges also
  // nudge the column sums a little.
  if (best === 0 || bestCost > 0.7 * cost(0)) return prev;
  const out = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    const r = y * n;
    for (let x = 0; x < n; x++) out[r + x] = prev[r + Math.min(n - 1, Math.max(0, x - best))];
  }
  return out;
}

function percentileAbs(arr, q) {
  // Approximate percentile from a strided sample; exact order is not needed.
  const step = Math.max(1, Math.floor(arr.length / 4000));
  const sample = [];
  for (let i = 0; i < arr.length; i += step) sample.push(Math.abs(arr[i]));
  sample.sort((a, b) => a - b);
  return sample[Math.min(sample.length - 1, Math.floor(q * sample.length))];
}
