// End-to-end check without a camera: render the moving code, film it with a
// simulated camera (scale, offset, blur, sensor noise, missed and doubled
// frames) and decode it. Run with `npm test` in web/.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

import { MotionDecoder } from "../js/decoder.js";
import { MotionField } from "../js/field.js";

const jsQR = createRequire(import.meta.url)("../vendor/jsQR.js");

function grayOf(rgba, size) {
  const g = new Uint8Array(size * size);
  for (let i = 0; i < g.length; i++) g[i] = rgba[i * 4];
  return g;
}

/** Bilinear "camera": the display covers `cover` of the view, shifted by (ox, oy). */
function film(src, srcSize, n, cover, ox, oy, noise, rand) {
  const out = new Uint8Array(n * n);
  const side = cover * n;
  const x0 = (n - side) / 2 + ox;
  const y0 = (n - side) / 2 + oy;
  const k = srcSize / side;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const sx = (x - x0) * k;
      const sy = (y - y0) * k;
      let v = 40; // the room around the screen: static, dim
      if (sx >= 0 && sy >= 0 && sx < srcSize - 1 && sy < srcSize - 1) {
        // Box-average the source footprint so the camera blurs like a lens.
        let s = 0;
        let c = 0;
        const r = Math.max(1, Math.floor(k / 2));
        for (let dy = -r; dy <= r; dy++) {
          for (let dx = -r; dx <= r; dx++) {
            const xx = Math.min(srcSize - 1, Math.max(0, Math.round(sx) + dx));
            const yy = Math.min(srcSize - 1, Math.max(0, Math.round(sy) + dy));
            s += src[yy * srcSize + xx];
            c++;
          }
        }
        v = 30 + (s / c) * 0.7;
      }
      v += (rand() - 0.5) * 2 * noise;
      out[y * n + x] = Math.max(0, Math.min(255, v));
    }
  }
  return out;
}

function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function scan({ cover, noise, shake, frames = 90 }) {
  const payload = "MQ:AbCdEfGhIjKlMnOp";
  const field = new MotionField(payload);
  const size = field.opt.size;
  const rgba = new Uint8ClampedArray(size * size * 4);
  const dec = new MotionDecoder(jsQR);
  const rand = mulberry32(7);
  for (let f = 0; f < frames; f++) {
    // Camera and display clocks drift: sometimes 0, usually 1, sometimes 2 steps.
    const r = rand();
    const steps = r < 0.1 ? 0 : r < 0.85 ? 1 : 2;
    for (let s = 0; s < steps; s++) field.step();
    field.render(rgba);
    const ox = (rand() - 0.5) * 2 * shake;
    const oy = (rand() - 0.5) * 2 * shake;
    dec.push(film(grayOf(rgba, size), size, dec.n, cover, ox, oy, noise, rand));
    if (f > 5 && f % 5 === 0) {
      const res = dec.decode();
      if (res && res.text) return { text: res.text, frames: f };
    }
  }
  return { text: null, frames };
}

test("decodes a code that fills most of the view", () => {
  const res = scan({ cover: 0.85, noise: 6, shake: 0 });
  assert.equal(res.text, "MQ:AbCdEfGhIjKlMnOp");
});

test("decodes a smaller, noisier, slightly shaky code", () => {
  const res = scan({ cover: 0.6, noise: 10, shake: 1 });
  assert.equal(res.text, "MQ:AbCdEfGhIjKlMnOp");
});

test("a single still frame does not decode", () => {
  const field = new MotionField("MQ:AbCdEfGhIjKlMnOp");
  const size = field.opt.size;
  const rgba = new Uint8ClampedArray(size * size * 4);
  field.render(rgba);
  assert.equal(jsQR(rgba, size, size), null);
});
