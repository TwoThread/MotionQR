// Nova end-to-end without a camera: render the ring code, film it with a
// simulated phone camera (scale, rotation, tilt, blur, shake, colour cast,
// overexposure, noise, dropped frames) and decode the token. Run with
// `npm test` in web/.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";

import { NovaBlob } from "../js/nova/blob.js";
import { BITS, PARITY, TOKEN_BYTES, decodeBits, encodeBits, rsDecode, rsEncode } from "../js/nova/codec.js";
import { NovaReader, analyze } from "../js/nova/reader.js";

const SIZE = 480;
const N = 256;

function rng(seed) {
  return () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
}

/**
 * Sample the rendered screen as a phone camera would see it. `tilt` squashes
 * one axis (viewing the screen at an angle), `shift` moves the view (shake),
 * `blur` widens the lens blur, `cast` is the exposure / white balance gain
 * per channel (values over 255 clip), `mix` is sensor colour crosstalk.
 */
function film(src, out, cam, rand, shift = [0, 0]) {
  const { cover, angle = 0, tilt = 1, noise = 8, cast = [1, 1, 1], mix = 0, blur = 1, room = [16, 18, 22] } = cam;
  const k = SIZE / (cover * N);
  const c = Math.cos(angle), s = Math.sin(angle);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = (x - N / 2 + shift[0]) / tilt, v = y - N / 2 + shift[1];
      const keystone = 1 + 0.12 * (v / N);
      const sx = Math.round((c * u - s * v) * k * keystone + SIZE / 2);
      const sy = Math.round((s * u + c * v) * k + SIZE / 2);
      let [r, g, b] = room;
      const step = Math.max(1, Math.round((k / 2) * blur));
      if (sx > step && sy > step && sx < SIZE - step - 1 && sy < SIZE - step - 1) {
        r = g = b = 0;
        for (let j = -1; j <= 1; j++) {
          for (let i = -1; i <= 1; i++) {
            const o = ((sy + j * step) * SIZE + sx + i * step) * 4;
            r += src[o];
            g += src[o + 1];
            b += src[o + 2];
          }
        }
        [r, g, b] = [r + (mix * (g + b)) / 2, g + (mix * (r + b)) / 2, b + (mix * (r + g)) / 2];
        r = (r / 9) * 1.3 * cast[0] + 12;
        g = (g / 9) * 1.3 * cast[1] + 12;
        b = (b / 9) * 1.3 * cast[2] + 14;
      }
      const o = (y * N + x) * 4;
      out[o] = r + (rand() - 0.5) * noise;
      out[o + 1] = g + (rand() - 0.5) * noise;
      out[o + 2] = b + (rand() - 0.5) * noise;
      out[o + 3] = 255;
    }
  }
}

/** Film for `seconds` at 30 fps; returns [{t, token}] for every accepted token. */
function scan(tokens, cam, { seconds = 2, switchAt = Infinity, freeze = false } = {}) {
  const blob = new NovaBlob({ size: SIZE });
  const reader = new NovaReader();
  const src = new Uint8ClampedArray(SIZE * SIZE * 4);
  const out = new Uint8ClampedArray(N * N * 4);
  const rand = rng(11);
  const found = [];
  const waits = new Set();
  blob.setToken(tokens[0]);
  blob.frame(0);
  let switched = false;
  for (let f = 0; f < seconds * 30; f++) {
    const ms = (f * 1000) / 30;
    if (!switched && ms >= switchAt) {
      blob.setToken(tokens[1]);
      switched = true;
    }
    if (!freeze || f === 0) {
      blob.frame(2000 + ms);
      blob.rasterize(src);
    }
    if (cam.dropEvery && f % cam.dropEvery === 0) continue;
    const shake = cam.shake ? [Math.sin(f * 1.7) * cam.shake, Math.cos(f * 1.3) * cam.shake] : [0, 0];
    film(src, out, cam, rand, shake);
    const { token, waiting } = reader.push(out, N, ms);
    if (waiting) waits.add(waiting);
    if (token) found.push({ t: ms, token });
  }
  return { found, waits };
}

const newToken = () => crypto.randomBytes(TOKEN_BYTES).toString("base64url");

test("Reed-Solomon corrects up to 3 byte errors", () => {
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

test("bits round-trip and every ring has lit arcs", () => {
  for (let i = 0; i < 200; i++) {
    const token = newToken();
    const bits = encodeBits(token);
    assert.equal(bits.length, BITS);
    assert.equal(decodeBits(bits), token);
  }
  const zeros = encodeBits("AAAAAAAA");
  for (let r = 0; r < 3; r++) assert.ok(zeros.slice(r * 32, r * 32 + 32).some((b) => b));
});

test("a single frame is enough to read the bits", () => {
  const blob = new NovaBlob({ size: SIZE });
  const src = new Uint8ClampedArray(SIZE * SIZE * 4);
  const out = new Uint8ClampedArray(N * N * 4);
  const rand = rng(5);
  let ok = 0;
  for (let i = 0; i < 12; i++) {
    const token = newToken();
    blob.setToken(token);
    blob.frame(10000 + i * 1777);
    blob.rasterize(src);
    film(src, out, { cover: 0.7, angle: i, noise: 10 }, rand);
    const view = analyze(out, N);
    if (view?.soft && decodeBits(Array.from(view.soft, (v) => (v > 0 ? 1 : 0))) === token) ok++;
  }
  assert.ok(ok >= 11, `${ok}/12 single frames decoded`);
});

const CAMERAS = {
  "straight, close": { cover: 0.8 },
  "very close (code fills the view)": { cover: 1.02, angle: 0.4 },
  "far away (about 2 m)": { cover: 0.3, angle: 0.8 },
  "tilted 40 degrees, warm cast": { cover: 0.7, angle: 0.5, tilt: 0.76, cast: [1.15, 1, 0.85] },
  "upside down, cool cast, 20 fps": { cover: 0.6, angle: 3.0, noise: 20, cast: [0.85, 1, 1.2], dropEvery: 3 },
  "overexposed, colours bleeding": { cover: 0.6, angle: -0.4, cast: [5, 5, 5], mix: 0.3 },
  "out of focus": { cover: 0.7, angle: 1.1, blur: 2.2 },
  "shaky hand": { cover: 0.7, angle: 0.2, shake: 3 },
  "screen in a bright room": { cover: 0.55, angle: 0.3, noise: 15, room: [150, 140, 120] },
};

for (const [name, cam] of Object.entries(CAMERAS)) {
  test(`reads through a simulated camera: ${name}`, () => {
    const token = newToken();
    const { found } = scan([token], cam);
    assert.ok(found.length > 0, "no decode");
    assert.ok(found.every((f) => f.token === token), "decoded a wrong token");
    assert.ok(found[0].t <= 800, `first token after ${found[0].t} ms`);
  });
}

test("a photo or screenshot of the code is refused", () => {
  const { found, waits } = scan([newToken()], { cover: 0.7, angle: 0.3 }, { seconds: 3, freeze: true });
  assert.equal(found.length, 0);
  assert.ok(waits.has("still"));
});

test("follows the display when the token rotates", () => {
  const a = newToken();
  const b = newToken();
  const { found } = scan([a, b], CAMERAS["straight, close"], { seconds: 4, switchAt: 2000 });
  assert.ok(found.some((f) => f.token === a && f.t < 2000));
  assert.ok(found.some((f) => f.token === b && f.t > 2000));
  assert.ok(found.every((f) => f.token === a || f.token === b));
});

test("nothing is decoded from an empty view", () => {
  const reader = new NovaReader();
  const frame = new Uint8ClampedArray(N * N * 4).fill(20);
  for (let i = 0; i < 60; i++) assert.equal(reader.push(frame, N, i * 33).token, null);
});
