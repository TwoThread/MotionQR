import assert from "node:assert/strict";
import { test } from "node:test";
import { UniversalCamera } from "../js/orbit/universal.js";
import { NovaCloud } from "../js/nova/cloud.js";
import { draw, DEFAULT } from "../js/orbit/art.js";
import { driftPhases } from "../js/orbit/drift-format.js";
import { meshPhases } from "../js/orbit/mesh-format.js";
import { verificationId, verificationToken } from "../js/orbit/verification.js";
import { tameExposure } from "../js/nova/scan.js";

const id = "4201fa3c81bccc55a4bed74b898742a0", token = "AQIDBAUG";
const size = 480;
function source() {
  return {
    canvas: { width: size }, videoWidth: size, videoHeight: size, readyState: 3, currentTime: 0,
    createImageData: width => ({ width, data: new Uint8ClampedArray(width * width * 4) }),
    putImageData(image) { this.pixels = image.data; },
    requestVideoFrameCallback() { throw Error("Camera callbacks unavailable"); }
  };
}

// The scanner draws the same source into two independently cropped canvases.
function scratch() {
  let data;
  return { getContext: () => ({
    drawImage(video, x, y, w, h, dx, dy, n) {
      const src = new Uint32Array(video.pixels.buffer);
      const out = new Uint32Array(n * n);
      for (let j = 0; j < n; j++) {
        const row = Math.floor(y + (j + 0.5) * h / n) * size;
        for (let i = 0; i < n; i++) out[j * n + i] = src[row + Math.floor(x + (i + 0.5) * w / n)];
      }
      data = new Uint8ClampedArray(out.buffer);
    },
    getImageData: () => ({ data })
  }) };
}

for (const shape of ["Cloud", "Drift", "Mesh", "light", "dark", "Verification"]) {
  test("universal camera detects " + shape + " without a format hint or media clock", () => {
    const video = source(), camera = new UniversalCamera(scratch()), canvas = scratch();
    const nova = ["light", "dark"].includes(shape);
    const cloud = nova && new NovaCloud({ size, theme: shape });
    if (cloud) cloud.setToken(token);
    const verify = shape === "Verification";
    const frames = shape === "Mesh" ? meshPhases(id) : driftPhases(verify ? verificationId(token) : id);
    let result;
    for (let i = 0; i < 60; i++) {
      const t = i * 1000 / 30;
      if (nova) {
        cloud.frame(2000 + t);
        video.pixels = cloud.pixels;
      } else draw(video, frames, { ...DEFAULT, shape: verify ? "Cloud" : shape }, 2 + t / 1000);
      result = camera.poll(video, canvas, t);
      if (result?.key || result?.token) break;
    }
    assert.equal(result?.token, nova || verify ? token : undefined);
    assert.equal(result?.key, nova || verify ? undefined : id);
    assert.equal(result?.kind, nova ? "Nova" : shape);
  });
}

test("universal camera never accepts a repeated Nova screenshot", () => {
  const video = source(), camera = new UniversalCamera(scratch()), canvas = scratch();
  const cloud = new NovaCloud({ size, theme: "light" });
  cloud.setToken(token);
  cloud.frame(2000);
  video.pixels = cloud.pixels;
  for (let i = 0; i < 40; i++) assert.equal(camera.poll(video, canvas, i * 35), null);
});

test("optional camera adjustments fall back when the device rejects them", async () => {
  let requested;
  await tameExposure({
    getCapabilities: () => ({ exposureCompensation: { min: -0.5 }, focusMode: ["continuous"] }),
    async applyConstraints(constraints) { requested = constraints; throw Error("Unavailable"); }
  });
  assert.deepEqual(requested.advanced, [{ exposureCompensation: -0.5, focusMode: "continuous" }]);
});

test("only reserved versioned payloads become server tokens", () => {
  for (const value of ["-_-_-_-_", "00000000", "aB0123YZ", token]) {
    const key = verificationId(value);
    assert.equal(key.length, 32);
    assert.equal(verificationToken(key), value);
    assert.equal(verificationToken(key.slice(0, -2) + "ff"), null);
    assert.equal(verificationToken("00" + key.slice(2)), null);
  }
  assert.equal(verificationToken(id), null);
  assert.throws(() => verificationId("too long for a token"));
});
