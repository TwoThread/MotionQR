import { OrbitCamera } from "../js/orbit/camera.js";
import { grayscale } from "../js/common.js";
import { driftPhases, parseDrift, PATTERNS_PER_SECOND } from "../js/orbit/drift-format.js";
import { travel } from "../js/orbit/travel.js";
import { OpticalReader } from "../js/orbit/optical.js";
import { readDrift } from "../js/orbit/drift.js";
import { meshPhases } from "../js/orbit/mesh-format.js";
import { draw, DEFAULT } from "../js/orbit/art.js";
import { readMesh } from "../js/orbit/mesh-reader.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { CELLS, RIM, INNER, PHASE_MS, phases, parsePhase, Reader, newId } from "../js/orbit/format.js";
import { readPhase } from "../js/orbit/reader.js";
import { seal, unseal } from "../js/orbit/vault.js";

const id = "4201fa3c81bccc55a4bed74b898742a0";
const patterns = phases(id);
test("eight distinct phases fit in one second and can arrive out of order", () => {
  assert.equal(patterns.length, 8);
  assert.ok(patterns.length * PHASE_MS < 1000);
  const reader = new Reader();
  const order = [6, 7, 0, 1, 1, 3, 4, 5, 6, 2];
  for (const [i, phase] of order.entries()) {
    const result = reader.push(parsePhase(patterns[phase]), i * PHASE_MS);
    assert.equal(result, i === order.length - 1 ? id : null);
  }
});

test("rejects corrupt cells, mixed IDs, duplicate and stale phases", () => {
  for (const pattern of patterns) {
    for (let i = 0; i < pattern.length; i++) {
      const changed = pattern.slice();
      changed[i] ^= 1;
      assert.equal(parsePhase(changed), null);
    }
  }
  const reader = new Reader();
  const [a, ...rest] = patterns.map(parsePhase);
  for (let i = 0; i < 12; i++) assert.equal(reader.push(a, i * 100), null);
  for (const frame of rest) assert.equal(reader.push(frame, 5500), null);
  assert.equal(reader.push(parsePhase(phases(newId())[0]), 5600), null);
  for (const frame of rest) assert.equal(reader.push(frame, 5700), null);
  assert.equal(reader.push(a, 5800), id);
  assert.equal(readPhase(new Uint8Array(480 ** 2), 480), null);
});

const size = 480;
function particleCanvas(width) {
  return {
    canvas: { width },
    createImageData: n => ({ width: n, data: new Uint8ClampedArray(4 * n * n) }),
    putImageData(image) { this.pixels = image.data; }
  };
}

function render(bits, legacy = false) {
  const gray = new Uint8Array(size ** 2).fill(20);
  function spot(x, y, r, color) {
    const w = legacy ? 1 : 1 + x * 0.00021 - y * 0.00009;
    const cx = 221 + (0.32 * x - 0.26 * y) / w;
    const cy = 240 + (0.21 * x + 0.28 * y) / w;
    const radius = r * 0.4 / w;
    const limit = Math.ceil(radius);
    for (let j = -limit; j <= limit; j++) for (let k = -limit; k <= limit; k++) {
      if (j * j + k * k <= radius * radius) gray[(Math.round(cy) + j) * size + Math.round(cx) + k] = color;
    }
  }
  if (legacy) {
    for (const x of [-315, 315]) for (const y of [-315, 315]) {
      spot(x, y, 35, 222);
      spot(x, y, 25, 15);
      spot(x, y, 13, 222);
    }
  } else {
    for (const r of [RIM, INNER]) for (let i = 0; i < 1500; i++) {
      const angle = i * Math.PI / 750;
      spot(r * Math.cos(angle), r * Math.sin(angle), 5, 210);
    }
  }
  CELLS.forEach(({ x, y }, i) => spot(x, y, 14, bits[i] ? 190 : 38));
  return readPhase(gray, size);
}

test("finds a tilted, rotated circle with no corner targets", () => {
  const reader = new Reader();
  for (const [i, bits] of patterns.entries()) {
    const frame = render(bits);
    assert.equal(frame?.phase, i);
    assert.equal(reader.push(frame, i * PHASE_MS), i === 7 ? id : null);
  }
});

test("earlier Orbit exports still scan with the same ID", () => {
  const legacy = [
    "11010100001001000101011010001110010000100000000111111010001111001000000110111100110011000101010111110000010011110101001110110100",
    "11010101001001000101011010001110101001001011111011010111010010111000100110000111010000101010000010001101111101011011011110001011"
  ];
  const reader = new Reader();
  const frames = legacy.map(bits => render(Array.from(bits, Number), true));
  assert.equal(reader.push(frames[1], 0), null);
  assert.equal(reader.push(frames[0], 800), id);
});

test("encrypted note requires its passphrase and matching ID", async () => {
  const password = "example test phrase only";
  const message = "A private note 🌊";
  const record = await seal(id, message, password);
  assert.ok(!JSON.stringify(record).includes(message));
  assert.equal(await unseal(id, record, password), message);
  await assert.rejects(unseal(id, record, "a different test phrase"));
  await assert.rejects(unseal(newId(), record, password));
});

test("all four lanes change every phase and tolerate independent rotation", () => {
  const reader = new Reader();
  for (let ring = 0; ring < 4; ring++) {
    const words = patterns.map(bits => bits.slice(32 * ring, 32 * ring + 32));
    assert.equal(new Set(words.map(bits => bits.join(""))).size, 8);
    for (const word of words) assert.equal(word.filter(Boolean).length, 17);
  }
  for (const [index, bits] of patterns.entries()) {
    const rotated = bits.map((_, i) => {
      const ring = i >> 5;
      const offset = (ring % 2 ? -1 : 1) * (index * 5 + ring * 9);
      return bits[ring * 32 + ((i + offset) & 31)];
    });
    assert.equal(reader.push(parsePhase(rotated), index * 100), index === 7 ? id : null);
  }
  assert.equal(parsePhase([...patterns[1].slice(0, 32), ...patterns[0].slice(32)]), null);
});

test("reads the particle pixels alone, across speeds and folds, in eight phases", () => {
  // Intentionally expose no path, text, or image drawing API. The scanner
  // only sees the colored surface written by the particle renderer.
  const g = particleCanvas(size);
  for (const [motion, speed] of [["Orbit", 1], ["Wave", 1.6], ["Bloom", 0.6]]) {
    const reader = new Reader();
    for (let i = 0; i < 8; i++) {
      const ms = (i + 3) * PHASE_MS + 50;
      draw(g, meshPhases(id), { ...DEFAULT, speed, motion }, ms / 1000);
      const frame = readMesh(g.pixels, size);
      assert.equal(frame?.phase, (i + 3) % 8);
      assert.equal(reader.push(frame, ms), i === 7 ? id : null);
    }
  }
  assert.equal(readMesh(new Uint8ClampedArray(4 * size * size), size), null);
});

test("accepts earlier fixed-ring circular clips", () => {
  const fixed = "00001000010000000011101101111110001100000010010001010110100011101010000001001001000000010000011110011010010000101011101100011111";
  assert.deepEqual(render(Array.from(fixed, Number))?.part, [0x42, 0x01]);
});

test("Drift recovers any four of six patterns in either direction", () => {
  for (const key of [id, "0".repeat(32), "f".repeat(32)]) {
    const frames = driftPhases(key);
    for (let a = 0; a < 6; a++) for (let b = a + 1; b < 6; b++) {
      const reader = new Reader();
      let result = null, now = 0;
      for (const j of [5, 2, 4, 1, 0, 3]) {
        if (j === a || j === b) continue;
        const bits = frames[j].map(bit => bit ^ (j & 1));
        bits[(j * 7 + a + b) % 64] ^= 1;
        const packet = parseDrift(bits);
        assert.equal(packet?.phase, j);
        assert.equal(result, null);
        result = reader.push(packet, now += 165);
      }
      assert.equal(result, key);
    }
  }
});

test("Drift rejects stale, duplicate and mixed packets", () => {
  const reader = new Reader();
  const packets = driftPhases(id).map(bits => parseDrift(bits));
  for (const j of [0, 1, 1, 2]) assert.equal(reader.push(packets[j], 100 * j), null);
  assert.equal(reader.push(packets[3], 5000), null);
  assert.equal(reader.parts.size, 1);
  assert.equal(reader.push(parseDrift(driftPhases("0".repeat(32))[2]), 5100), null);
  assert.equal(reader.parts.size, 1);
  const corrupted = new Reader();
  packets[2].part[0] ^= 16;
  for (const packet of packets.slice(0, 4)) assert.equal(corrupted.push(packet, 5200), null);
});

test("Drift positions and velocities are continuous through every turn and loop", () => {
  const frames = driftPhases(id);
  const at = seconds => {
    const out = new Float32Array(64);
    travel(frames, seconds, out);
    return out;
  };
  assert.deepEqual(at(0), at(12 / PATTERNS_PER_SECOND));
  for (let i = 1; i <= 12; i++) {
    const t = i / PATTERNS_PER_SECOND;
    const left = at(t - 0.001), mid = at(t), right = at(t + 0.001);
    for (let j = 0; j < 64; j++) {
      assert.ok(Math.abs(right[j] - left[j]) < 0.089);
      assert.ok(Math.abs(left[j] + right[j] - 2 * mid[j]) < 0.001);
    }
  }
});

test("Drift scans grayscale motion at 20–60 fps with dropped frames, never a still", () => {
  const g = particleCanvas(size);
  const frames = driftPhases(id);
  for (const fps of [20, 24, 25, 30, 50, 60]) {
    const reader = new OpticalReader();
    let result;
    for (let i = 0; i < fps; i++) {
      if (i % 5 === 3) continue;
      draw(g, frames, { ...DEFAULT, shape: "Drift" }, 0.317 + i / fps);
      const gray = grayscale(g.pixels);
      if (!i) assert.equal(readDrift(gray, gray, size), null);
      for (let j = 0; j < gray.length; j++) {
        g.pixels[j * 4] = g.pixels[j * 4 + 1] = g.pixels[j * 4 + 2] = gray[j];
      }
      result = reader.push(g.pixels, size, i * 1000 / fps);
      if (result?.key) break;
    }
    assert.equal(result?.key, id, fps + " fps");
    assert.equal(result.total, 4);
  }
});

test("Drift finds a moving, off-centre display without a contrasting border", () => {
  const side = 384;
  const g = particleCanvas(side);
  const reader = new OpticalReader(), frames = driftPhases(id);
  const pixels = new Uint8ClampedArray(4 * size * size);
  let result;
  for (let i = 0; i < 30; i++) {
    const t = i / 30;
    draw(g, frames, { ...DEFAULT, shape: "Drift", motion: "Wave" }, t + 2.418);
    pixels.fill(0);
    const left = 39 + Math.round(3 * Math.cos(4 * t));
    const top = 54 + Math.round(5 * Math.sin(3 * t));
    for (let y = 0; y < side; y++) {
      const start = y * 4 * side;
      pixels.set(g.pixels.subarray(start, start + 4 * side), ((y + top) * size + left) * 4);
    }
    result = reader.push(pixels, size, t * 1000, { camera: true });
    if (result?.key) break;
  }
  assert.equal(result?.key, id);
});

test("Drift tracks a small, tilted, off-center logo at 20 fps", () => {
  const g = particleCanvas(size);
  const frames = driftPhases(id), reader = new OpticalReader();
  const pixels = new Uint8ClampedArray(4 * size * size);
  let result, tracked = false;
  for (let i = 0; i < 20; i++) {
    const t = i / 20;
    draw(g, frames, { ...DEFAULT, shape: "Drift" }, 1.33 + t);
    const gray = grayscale(g.pixels);
    const cx = Math.round(316 + 5 * Math.sin(4 * t)), cy = Math.round(159 + 4 * Math.cos(3 * t));
    const angle = 0.28 + t * 0.06, c = Math.cos(angle), s = Math.sin(angle);
    pixels.fill(0);
    // Project the artwork into a 200 px tilted square. Box filter
    // the grayscale capture to approximate a soft camera at a distance.
    for (let y = -125; y <= 125; y++) for (let x = -125; x <= 125; x++) {
      const u = Math.round(size / 2 + (c * x + s * y) * size / 200);
      const v = Math.round(size / 2 + (c * y - s * x) * size / 184);
      if (u < 1 || v < 1 || u >= size - 1 || v >= size - 1) continue;
      const k = u + v * size, j = 4 * (cx + x + (cy + y) * size);
      const value = (gray[k] + gray[k + 1] + gray[k - 1] + gray[k + size] + gray[k - size]) / 5;
      pixels[j] = pixels[j + 1] = pixels[j + 2] = value;
      pixels[j + 3] = 255;
    }
    result = reader.push(pixels, size, i * 50, { camera: true });
    if (reader.target) {
      tracked = true;
      assert.ok(Math.hypot(reader.target.x - cx, reader.target.y - cy) < 8);
    }
    if (result?.key) break;
  }
  assert.ok(tracked);
  assert.equal(result?.key, id);
});

test("live Cloud scan uses the display clock even when camera timestamps and callbacks stall", () => {
  const camera = new OrbitCamera(), g = particleCanvas(size), frames = driftPhases(id);
  const video = {
    videoWidth: size, videoHeight: size, readyState: 2, currentTime: 0,
    requestVideoFrameCallback() { throw new Error("No camera callbacks"); }
  };
  const scratch = {
    width: size, height: size,
    getContext: () => ({ drawImage() {}, getImageData: () => ({ data: g.pixels.slice() }) })
  };
  let result;
  for (let i = 0; i < 45; i++) {
    const now = i * 1000 / 30;
    draw(g, frames, { ...DEFAULT, shape: "Cloud" }, 0.4 + now / 1000);
    result = camera.poll(video, scratch, now);
    assert.equal(camera.lastFrame, now);
    assert.equal(camera.poll(video, scratch, now + 16), null);
    if (result?.key) break;
  }
  assert.equal(result?.key, id);
  assert.equal(result.kind, "Cloud");
});

test("live sampling ignores repeated images and recovers when fresh pixels arrive", () => {
  const camera = new OrbitCamera(), video = { videoWidth: size, videoHeight: size, readyState: 1 };
  const pixels = new Uint8ClampedArray(4 * size * size);
  const scratch = {
    getContext: () => ({ drawImage() {}, getImageData: () => ({ data: pixels.slice() }) })
  };
  const times = [];
  camera.optics.push = (_, n, now) => times.push(now);
  camera.poll(video, scratch, 0);
  assert.equal(camera.lastFrame, null);
  video.readyState = 2;
  for (let t = 40; t <= 2000; t += 40) camera.poll(video, scratch, t);
  assert.equal(camera.lastFrame, 40);
  pixels.fill(128);
  camera.poll(video, scratch, 2040);
  assert.deepEqual(times, [40, 2040]);
});

test("camera samples a small target at native resolution and releases a lost crop", () => {
  const camera = new OrbitCamera(), crops = [];
  const video = { videoWidth: 720, videoHeight: 1280 };
  const scratch = {
    getContext: () => ({
      drawImage(_, x, y, w) { crops.push([x, y, w]); },
      getImageData() { return { data: new Uint8ClampedArray(4 * size * size).fill(crops.length) }; }
    })
  };
  const poses = [{ x: 320, y: 160, r: 50 }, { x: 240, y: 240, r: 75 }, null];
  camera.optics.push = function () { this.pose = this.target = poses.shift(); };
  camera.sample(video, scratch, 0);
  camera.sample(video, scratch, 50);
  assert.ok(Math.abs(crops[1][2] - 480) < 1e-6);
  assert.ok(Math.abs(camera.target.x - 320) < 1e-6);
  assert.ok(Math.abs(camera.target.y - 160) < 1e-6);
  assert.equal(camera.target.r, 50);
  const region = camera.region;
  camera.sample(video, scratch, 100);
  assert.equal(camera.region, region);
  camera.sample(video, scratch, 200);
  assert.equal(camera.region, null);
});

test("fine Drift retains a first packet across focus loss and changing exposure", () => {
  const g = particleCanvas(size), frames = driftPhases(id);
  const reader = new OpticalReader(), pixels = new Uint8ClampedArray(4 * size * size);
  let first = -1, result;
  for (let i = 0; i < 25; i++) {
    const time = i / 20;
    draw(g, frames, { ...DEFAULT, shape: "Drift", motion: "Wave" }, 3.055 + time);
    const gray = grayscale(g.pixels);
    const gain = 1.8 + 0.45 * Math.sin(16 * time) + 0.16 * Math.sin(57 * time);
    pixels.fill(0);
    if (first < 0 || i > first + 2) {
      for (let k = size; k < gray.length - size; k++) {
        assert.ok(g.pixels[4 * k + 2] <= 204);
        const blurred = (gray[k] * 2 + gray[k - 1] + gray[k + 1] + gray[k - size] + gray[k + size]) / 6;
        pixels[k * 4] = pixels[k * 4 + 1] = pixels[k * 4 + 2] = gain * blurred + 8;
        pixels[k * 4 + 3] = 255;
      }
    }
    result = reader.push(pixels, size, time * 1000, { camera: true });
    if (result?.count === 1 && first < 0) first = i;
    if (first >= 0 && i <= first + 2) assert.equal(reader.reader.parts.size, 1);
    if (result?.key) break;
  }
  assert.ok(first >= 0);
  assert.equal(result?.key, id);
});

test("Drift needs temporal changes even when the outline is recognizable", () => {
  const g = particleCanvas(size);
  const reader = new OpticalReader();
  draw(g, driftPhases(id), { ...DEFAULT, shape: "Drift" }, 0.5);
  for (let i = 0; i < 12; i++) {
    assert.equal(reader.push(g.pixels, size, i * 50, { camera: true }), null);
  }
  assert.ok(reader.history.at(-1).pose);
});

test("Mesh stays readable when a dark page surrounds the display in a phone frame", () => {
  const side = 352;
  const g = particleCanvas(side);
  const reader = new Reader(), screen = new Uint8ClampedArray(size * size * 4);
  for (let p = 0; p < screen.length; p += 4) screen.set([20, 25, 42, 255], p);
  for (let i = 0; i < 8; i++) {
    draw(g, meshPhases(id), DEFAULT, 0.05 + i / 10);
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      const q = 4 * (y * side + x);
      const p = 4 * ((y + 58) * size + x + 71);
      screen[p] = 8 + 0.9 * g.pixels[q];
      screen[p + 1] = 8 + g.pixels[q + 1];
      screen[p + 2] = 8 + g.pixels[q + 2];
    }
    const result = reader.push(readMesh(screen, size), i * PHASE_MS);
    assert.equal(result, i === 7 ? id : null);
  }
});

test("Cloud recovers the Drift ID on white across motion styles and exposure changes", () => {
  const g = particleCanvas(size), frames = driftPhases(id);
  for (const [motion, fps] of [["Bloom", 20], ["Wave", 24], ["Orbit", 30]]) {
    const reader = new OpticalReader();
    let result;
    for (let i = 0; i < fps * 2; i++) {
      if (i % 7 === 3) continue;
      draw(g, frames, { ...DEFAULT, shape: "Cloud", motion }, 1.19 + i / fps);
      const gain = 0.76 + 0.12 * Math.sin(i * 0.4);
      const gray = grayscale(g.pixels);
      for (let j = 0; j < gray.length; j++) {
        g.pixels[j * 4] = g.pixels[j * 4 + 1] = g.pixels[j * 4 + 2] = gray[j] * gain;
      }
      result = reader.push(g.pixels, size, i * 1000 / fps);
      if (result?.key) break;
    }
    assert.equal(result?.key, id, motion);
    assert.equal(result.kind, "Cloud");
    assert.equal(result.total, 4);
  }
});

test("Cloud preview cannot recover an ID from a repeated still", () => {
  const g = particleCanvas(size), scanner = new OpticalReader();
  draw(g, driftPhases(id), { ...DEFAULT, shape: "Cloud" }, 0.17);
  for (let i = 0; i < 30; i++) {
    assert.equal(scanner.push(g.pixels, size, i * 33, { preview: "Cloud" }), null);
  }
});

test("Cloud ignores the blurred edges of a bright square against dark UI", () => {
  const side = 180, margin = (size - side) / 2;
  const g = particleCanvas(side), frames = driftPhases(id);
  const pixels = new Uint8ClampedArray(size * size * 4);
  const reader = new OpticalReader();
  let result;
  for (let i = 0; i < 60; i++) {
    draw(g, frames, { ...DEFAULT, shape: "Cloud" }, 2.32 + i / 30);
    for (let y = -1; y <= side; y++) {
      for (let x = -1; x <= side; x++) {
        const d = Math.min(x, y, side - 1 - x, side - 1 - y);
        const j = 4 * ((y + margin) * size + x + margin);
        for (let c = 0; c < 3; c++) {
          pixels[j + c] = d < 0 ? 35 : d === 0 ? 220 : g.pixels[(y * side + x) * 4 + c];
        }
        pixels[j + 3] = 255;
      }
    }
    result = reader.push(pixels, size, i * 1000 / 30, { camera: true });
    if (result?.key) break;
  }
  assert.equal(result?.key, id);
});
