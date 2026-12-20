// Nova end-to-end without a camera: render the animated sphere, film it with
// a simulated phone camera (scale, rotation, keystone, blur, colour cast,
// sensor noise, dropped frames) and decode the token. Run with `npm test`.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";

import { NovaBlob } from "../js/nova/blob.js";
import { CYCLE_MS, PARITY, SYMBOLS, DATA_BITS, TOKEN_BYTES, decodeBits, encodeSymbols, rsDecode, rsEncode } from "../js/nova/codec.js";
import { NovaReader } from "../js/nova/reader.js";

const SIZE = 480;
const N = 256;

function rng(seed) {
  return () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
}

/** Sample the rendered screen as a camera would see it, into an n x n RGBA frame. */
function film(src, out, { cover, angle, noise, cast, rand, room = [16, 18, 22], mix = 0 }) {
  const k = SIZE / (cover * N);
  const c = Math.cos(angle), s = Math.sin(angle);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x - N / 2 + 3, v = y - N / 2 - 2;
      const keystone = 1 + 0.1 * (v / N);
      const sx = Math.round((c * u - s * v) * k * keystone + SIZE / 2);
      const sy = Math.round((s * u + c * v) * k + SIZE / 2);
      let [r, g, b] = room; // the room around the screen
      if (sx > 1 && sy > 1 && sx < SIZE - 2 && sy < SIZE - 2) {
        r = g = b = 0;
        for (let j = -1; j <= 1; j++) {
          for (let i = -1; i <= 1; i++) {
            const o = ((sy + j) * SIZE + sx + i) * 4;
            r += src[o];
            g += src[o + 1];
            b += src[o + 2];
          }
        }
        // Sensor colour crosstalk, then exposure gain (clipped at 255).
        [r, g, b] = [r + mix * (g + b) / 2, g + mix * (r + b) / 2, b + mix * (r + g) / 2];
        r = (r / 9) * 1.4 * cast[0] + 12;
        g = (g / 9) * 1.4 * cast[1] + 12;
        b = (b / 9) * 1.4 * cast[2] + 14;
      }
      const o = (y * N + x) * 4;
      out[o] = r + (rand() - 0.5) * noise;
      out[o + 1] = g + (rand() - 0.5) * noise;
      out[o + 2] = b + (rand() - 0.5) * noise;
      out[o + 3] = 255;
    }
  }
}

/** Run the camera for `seconds`; returns [{t, token}] for every decode. */
function scan(tokens, camera, seconds = 5, switchAt = Infinity) {
  const blob = new NovaBlob({ size: SIZE });
  const reader = new NovaReader();
  const src = new Uint8ClampedArray(SIZE * SIZE * 4);
  const out = new Uint8ClampedArray(N * N * 4);
  const rand = rng(11);
  const found = [];
  blob.setToken(tokens[0]);
  for (let f = 0; f < seconds * 30; f++) {
    const t = 1700 + (f * 1000) / 30; // start mid-animation
    if (f * (1000 / 30) >= switchAt) blob.setToken(tokens[1]);
    if (camera.dropEvery && f % camera.dropEvery === 0) continue;
    blob.frame(t);
    blob.rasterize(src);
    film(src, out, { ...camera, rand });
    const { token } = reader.push(out, N);
    if (token) found.push({ t: (f * 1000) / 30, token });
  }
  return found;
}

const newToken = () => crypto.randomBytes(TOKEN_BYTES).toString("base64url");

test("Reed-Solomon corrects up to 2 byte errors", () => {
  const rand = rng(3);
  for (let trial = 0; trial < 300; trial++) {
    const data = Uint8Array.from({ length: TOKEN_BYTES }, () => Math.floor(rand() * 256));
    const block = rsEncode(data);
    const errors = trial % (Math.floor(PARITY / 2) + 1);
    const hit = new Set();
    while (hit.size < errors) hit.add(Math.floor(rand() * block.length));
    for (const i of hit) block[i] ^= 1 + Math.floor(rand() * 255);
    assert.deepEqual(rsDecode(block), data);
  }
});

test("symbols round-trip and always show both colours", () => {
  for (let i = 0; i < 200; i++) {
    const token = newToken();
    const symbols = encodeSymbols(token);
    assert.equal(symbols.length, SYMBOLS);
    const flat = new Uint8Array(SYMBOLS * DATA_BITS);
    symbols.forEach((s, k) => flat.set(s, k * DATA_BITS));
    assert.equal(decodeBits(flat), token);
  }
  const zeros = encodeSymbols("AAAAAAAA");
  for (const s of zeros) assert.ok(s.some((b) => b) && s.some((b) => !b));
});

const CAMERAS = {
  "straight, close": { cover: 0.8, angle: 0, noise: 8, cast: [1, 1, 1] },
  "very close (sphere fills the view)": { cover: 1.1, angle: 0.1, noise: 8, cast: [1, 1, 1] },
  "tilted 30 deg, warm cast": { cover: 0.6, angle: 0.52, noise: 20, cast: [1.15, 1, 0.85] },
  "upside down, cool cast, 20 fps": { cover: 0.5, angle: 3.0, noise: 25, cast: [0.85, 1, 1.2], dropEvery: 3 },
  "sideways, small": { cover: 0.35, angle: -1.57, noise: 12, cast: [1, 1, 1] },
  "far away (about 2 m)": { cover: 0.17, angle: 0.8, noise: 10, cast: [1, 1, 1] },
  "overexposed": { cover: 0.6, angle: -0.4, noise: 10, cast: [3, 3, 3] },
  "phone camera: very bright, colours bleeding": { cover: 0.5, angle: 0.2, noise: 10, cast: [5, 5, 5], mix: 0.3 },
  "screen in a bright room": { cover: 0.55, angle: 0.3, noise: 15, cast: [1, 1, 1], room: [150, 140, 120] },
};

for (const [name, camera] of Object.entries(CAMERAS)) {
  test(`decodes through a simulated camera: ${name}`, () => {
    const token = newToken();
    const found = scan([token], camera, 5);
    assert.ok(found.length > 0, "no decode");
    assert.ok(found.every((f) => f.token === token), "decoded a wrong token");
    assert.ok(found[0].t <= CYCLE_MS * 1.7, `first decode took ${found[0].t} ms`);
  });
}

test("follows the display when the token rotates", () => {
  const a = newToken();
  const b = newToken();
  const found = scan([a, b], CAMERAS["straight, close"], 8, 3000);
  assert.ok(found.some((f) => f.token === a && f.t < 3000));
  assert.ok(found.some((f) => f.token === b && f.t > 3000));
  assert.ok(found.every((f) => f.token === a || f.token === b));
});

test("nothing is decoded from an empty view", () => {
  const reader = new NovaReader();
  const frame = new Uint8ClampedArray(N * N * 4).fill(20);
  for (let i = 0; i < 60; i++) assert.equal(reader.push(frame, N).token, null);
});
