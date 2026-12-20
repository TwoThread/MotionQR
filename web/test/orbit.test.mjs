import { grayscale } from "../js/common.js";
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
  const g = {
    canvas: { width: size },
    createImageData: n => ({ width: n, data: new Uint8ClampedArray(4 * n * n) }),
    putImageData(image) { this.pixels = image.data; }
  };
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

test("Drift reads position changes in grayscale at 20–60 fps, never a still", () => {
  const g = {
    canvas: { width: size },
    createImageData: n => ({ width: n, data: new Uint8ClampedArray(4 * n * n) }),
    putImageData(image) { this.pixels = image.data; }
  };
  const frames = meshPhases(id);
  for (const fps of [20, 24, 25, 30, 50, 60]) {
    const reader = new Reader();
    let previous = null, key = null;
    for (let i = 0; i < fps; i++) {
      draw(g, frames, { ...DEFAULT, shape: "Drift" }, 0.317 + i / fps);
      const gray = grayscale(g.pixels);
      if (!i) assert.equal(readDrift(gray, gray, size), null);
      const phase = readDrift(previous, gray, size);
      previous = gray;
      key = reader.push(phase, i * 1000 / fps);
      if (key) break;
    }
    assert.equal(key, id, fps + " fps");
  }
});

test("Mesh stays readable when a dark page surrounds the display in a phone frame", () => {
  const side = 352;
  const g = {
    canvas: { width: side },
    createImageData: n => ({ width: n, data: new Uint8ClampedArray(4 * n * n) }),
    putImageData(image) { this.pixels = image.data; }
  };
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
