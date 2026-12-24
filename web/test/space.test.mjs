// Space end to end without a camera: render the surface, film it with a
// simulated phone and read the ID back.
import assert from "node:assert/strict";
import { test } from "node:test";

import { grayscale } from "../js/common.js";
import { draw as drawOrbit } from "../js/orbit/art.js";
import { driftPhases } from "../js/orbit/drift-format.js";
import { DEFAULT, MOTIONS, PALETTES, SHAPES, draw, lowContrast } from "../space/art.js";
import { SpaceCamera } from "../space/camera.js";
import { CELLS, PATTERNS, PATTERNS_PER_SECOND, newId, parsePattern, patterns, recover } from "../space/format.js";
import { SpaceReader } from "../space/reader.js";
import { drawSphere } from "../space/sphere.js";
import { Stream, travel } from "../space/travel.js";

const N = 480;
const id = "4201fa3c81bccc55";

function screen(width = N) {
  return {
    canvas: { width },
    createImageData: n => ({ width: n, data: new Uint8ClampedArray(4 * n * n) }),
    putImageData(image) { this.pixels = image.data; },
  };
}

function random(seed) {
  let s = seed;
  return () => (s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
}

/** A gray camera frame of the screen: size, lean, exposure, glare and noise. */
function film(pixels, { cover = 0.7, lean = 0, gain = 0.85, glare = 0, noise = 6, glow = 0, x = 0, y = 0 }, rand) {
  const gray = grayscale(pixels), out = new Uint8Array(N * N);
  for (let v = 0; v < N; v++) for (let u = 0; u < N; u++) {
    const a = (u - N / 2 - x) / cover, b = (v - N / 2 - y) / cover, w = 1 + lean * a / N;
    const i = Math.floor(a * w + N / 2), j = Math.floor(b * w + N / 2);
    let value = 16;
    if (i >= 0 && j >= 0 && i < N - 1 && j < N - 1) {
      const p = j * N + i;
      value = (gray[p] + gray[p + 1] + gray[p + N] + gray[p + N + 1]) / 4;
    }
    value = value * gain + 8 + glare * Math.max(0, 1 - Math.hypot(u - 300, v - 180) / 240) + noise * (rand() + rand() - 1);
    out[v * N + u] = Math.max(0, Math.min(255, value));
  }
  return glow ? shine(out, glow) : out;
}

/** Light spilling around bright areas, as in an overexposed picture. */
function shine(gray, amount) {
  const B = 8, n = N / B;
  let light = new Float32Array(n * n);
  for (let i = 0; i < gray.length; i++) light[Math.floor(i / N / B) * n + Math.floor(i % N / B)] += gray[i] / (B * B);
  for (let pass = 0; pass < 2; pass++) {
    light = light.map((_, i) => {
      let sum = 0;
      for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
        const v = Math.max(0, Math.min(n - 1, Math.floor(i / n) + y)), u = Math.max(0, Math.min(n - 1, i % n + x));
        sum += light[v * n + u];
      }
      return sum / 9;
    });
  }
  return gray.map((v, i) => Math.min(255, v + amount * light[Math.floor(i / N / B) * n + Math.floor(i % N / B)]));
}

/** Seconds until the ID is read, or null. */
function scan(camera = {}, { fps = 30, start = 1.19, seconds = 2, drop = 0, frames = patterns(id), render = draw, freeze = false, need, ...design } = {}) {
  const g = screen(), reader = new SpaceReader(need), rand = random(7);
  for (let i = 0; i < seconds * fps; i++) {
    const t = i / fps;
    if (!freeze || !i) render(g, frames, { ...DEFAULT, ...design }, start + t);
    if (drop && i % drop === drop - 1) continue;
    const shake = { x: 4 * Math.sin(5 * t), y: 3 * Math.cos(4 * t) };
    const result = reader.push(film(g.pixels, { ...shake, ...camera }, rand), N, t * 1000);
    if (result?.key) {
      assert.equal(result.key, id);
      return t;
    }
  }
  return null;
}

test("any two of the four patterns rebuild the ID, in either polarity, with a wrong bit each", () => {
  for (const key of [id, "0".repeat(16), "f".repeat(16), ...Array.from({ length: 50 }, newId)]) {
    const parsed = patterns(key).map((bits, i) => {
      const seen = bits.map(bit => bit ^ (i >> 1));
      seen[(i * 23 + 5) % CELLS] ^= 1;
      return parsePattern(seen);
    });
    for (let a = 0; a < PATTERNS; a++) {
      assert.equal(parsed[a].index, a);
      assert.equal(parsed[a].inverted, a >> 1);
      for (let b = 0; b < PATTERNS; b++) assert.equal(recover(parsed[a], parsed[b]), a === b ? null : key);
    }
  }
});

test("patterns of different IDs do not combine", () => {
  const a = patterns(id).map(bits => parsePattern(bits));
  const b = patterns("0123456789abcdef").map(bits => parsePattern(bits));
  for (let i = 0; i < PATTERNS; i++) for (let j = 0; j < PATTERNS; j++) assert.equal(recover(a[i], b[j]), null);
});

test("the motion never jumps, also where it turns back and repeats", () => {
  const frames = patterns(id);
  const read = t => { const out = new Float32Array(CELLS); travel(frames, t, out); return out; };
  assert.deepEqual(read(0), read(2 * PATTERNS / PATTERNS_PER_SECOND));
  for (let i = 1; i <= 2 * PATTERNS; i++) {
    const t = i / PATTERNS_PER_SECOND, left = read(t - 0.001), mid = read(t), right = read(t + 0.001);
    for (let j = 0; j < CELLS; j++) assert.ok(Math.abs(left[j] + right[j] - 2 * mid[j]) < 0.01);
  }
});

test("one code flows into the next: nothing jumps, whenever the change comes", () => {
  const codes = [id, "0123456789abcdef", "ffffffff00000000"].map(patterns), dt = 0.001;
  for (const balanced of [false, true]) {
    // How fast and how abruptly dots move while one code repeats.
    const measure = (source, changes) => {
      const out = [0, 1, 2].map(() => new Float32Array(CELLS));
      let speed = 0, jerk = 0;
      for (let i = 0; i < 5000; i++) {
        const t = 1 + i * dt;
        if (changes[0]?.at <= t) source.change(changes.shift().frames, t);
        const [a, b, c] = [out[(i + 1) % 3], out[(i + 2) % 3], out[i % 3]];
        travel(source, t, c, balanced);
        if (i > 1) for (let j = 0; j < CELLS; j++) {
          speed = Math.max(speed, Math.abs(c[j] - b[j]));
          jerk = Math.max(jerk, Math.abs(c[j] + a[j] - 2 * b[j]));
        }
      }
      return { speed, jerk };
    };
    const usual = measure(new Stream(codes[0]), []);
    for (let k = 0; k < 8; k++) {
      const { speed, jerk } = measure(new Stream(codes[0]), [{ at: 1.3 + k / 64, frames: codes[1] }, { at: 2.1 + k / 50, frames: codes[2] }]);
      assert.ok(speed < 1.5 * usual.speed && jerk < 1.2 * usual.jerk, `${balanced} ${k}: ${speed / usual.speed} ${jerk / usual.jerk}`);
    }
  }
});

test("the next code reads within 0.6 s of the change, by a phone that already watched the old one", () => {
  const old = "0123456789abcdef";
  for (const shape of SHAPES) for (let k = 0; k < 4; k++) {
    const g = screen(), reader = new SpaceReader(), rand = random(3 + k), stream = new Stream(patterns(old));
    const swap = 0.5 + k * 0.045;
    let read = null, changed = false;
    for (let i = 0; i < 60 && read === null; i++) {
      const t = i / 30;
      if (!changed && t >= swap) { changed = true; stream.change(patterns(id), 1.19 + t); }
      draw(g, stream, { ...DEFAULT, shape }, 1.19 + t);
      const key = reader.push(film(g.pixels, {}, rand), N, 1000 * t)?.key;
      if (key && key !== old) { assert.equal(key, id); read = t - swap; }
    }
    assert.ok(read !== null && read < 0.6, `${shape}: ${read}`);
  }
});

test("reads within half a second from any starting moment, in every style", () => {
  for (const shape of SHAPES) for (const [i, motion] of MOTIONS.entries()) {
    for (let k = 0; k < 3; k++) {
      const time = scan({}, { shape, motion, start: 0.31 + i * 2.7 + k * 0.045 });
      assert.ok(time !== null && time < 0.5, `${shape} ${motion}: ${time}`);
    }
  }
});

test("Sphere keeps the scan signal subtle and returns to neutral between patterns", () => {
  const g = screen(400), frames = patterns(id), design = { ...DEFAULT, shape: "Sphere" };
  // Freeze the waves while the scanner clock runs through a full cycle.
  const frame = tick => {
    draw(g, frames, design, tick / PATTERNS_PER_SECOND, 0.75);
    return grayscale(g.pixels);
  };
  const neutral = frame(0), brightness = neutral.reduce((sum, v) => sum + v, 0);
  for (let i = 0; i < 2 * PATTERNS; i++) {
    assert.deepEqual(frame(i + 1), neutral);
    for (const phase of [0.25, 0.75]) {
      const change = frame(i + phase).reduce((sum, v, j) => sum + Math.abs(v - neutral[j]), 0);
      assert.ok(change > 0 && change < 0.04 * brightness, String(change / brightness));
    }
  }
});

test("Sphere waves drift smoothly without mirrored or repeated quadrants", () => {
  // Neutralize the ID signal and palette so only the wave motion remains.
  const offsets = new Float32Array(CELLS), n = 400;
  const colors = { start: "#ffffff", end: "#ffffff", background: "#000000" };
  const frame = (t, seed = 1.24) => {
    const image = screen(n).createImageData(n);
    drawSphere(image, offsets, "Orbit", t, seed, colors);
    return grayscale(image.data);
  };
  const start = frame(0.3), later = frame(1.7);
  const difference = other => other.reduce((sum, v, i) => sum + Math.abs(v - start[i]), 0);
  const step = difference(frame(0.31)), sweep = difference(later);
  assert.ok(step > 0 && step < sweep / 5);
  const motion = later.map((v, i) => Math.abs(v - start[i]));
  let reflected = 0, rotated = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const change = motion[y * n + x];
    reflected += Math.abs(change - motion[y * n + n - 1 - x]);
    rotated += Math.abs(change - motion[x * n + n - 1 - y]);
  }
  assert.ok(reflected > sweep / 2 && rotated > sweep / 2);
  assert.ok(difference(frame(0.3, 4.56)) > sweep / 2);
  assert.deepEqual(frame(0.3), start);
});

for (const [name, camera, options] of [
  ["20 fps", {}, { fps: 20 }],
  ["60 fps with every fourth frame lost", {}, { fps: 60, drop: 4 }],
  ["small, off to the side", { cover: 0.32, x: 90, y: -70 }],
  ["filling the view", { cover: 1 }],
  ["a dim screen", { gain: 0.4, noise: 14 }],
  ["a reflection on the screen", { glare: 45 }],
  ["from an angle", { lean: 0.22 }],
  ["a black screen the camera made far too bright", { gain: 6, glow: 0.5, noise: 16 }, { shape: "Night" }],
  ["an overexposed Sphere", { gain: 6, glow: 0.5, noise: 16 }, { shape: "Sphere" }],
  ["a tilted Sphere with four required patterns", { lean: 0.22 }, { shape: "Sphere", need: 4 }],
  ["fast Sphere waves", {}, { shape: "Sphere", speed: 1.6, motion: "Wave", need: 4 }],
]) {
  test(`reads through a simulated camera: ${name}`, () => {
    const time = scan(camera, options);
    assert.ok(time !== null && time < 1.5, String(time));
  });
}

// A phone sees the canvas at half size, with the dots spread out by soft
// focus. Average a patch of the display for each camera pixel, keeping RGB.
function filmColor(pixels, x, y) {
  const out = new Uint8ClampedArray(4 * N * N);
  for (let v = 4; v < N - 4; v += 2) for (let u = 4; u < N - 4; u += 2) {
    const p = 4 * ((N / 4 + y + v / 2) * N + N / 4 + x + u / 2);
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let j = v - 4; j < v + 4; j++) {
        for (let i = u - 4; i < u + 4; i++) sum += pixels[4 * (j * N + i) + c];
      }
      out[p + c] = 8 + 0.85 * sum / 64;
    }
    out[p + 3] = 255;
  }
  return out;
}

const customColors = {
  Cloud: { start: "#7e22ce", end: "#c2410c", background: "#fff5dc" },
  Seed: { start: "#b8400a", end: "#7a1fa2", background: "#fff8e6" },
  Night: { start: "#fe6179", end: "#fbd06a", background: "#180d2c" },
  Sphere: { start: "#9b55ed", end: "#ff9be8", background: "#130421" },
};

for (const shape of SHAPES) for (const colors of [undefined, customColors]) {
  test(`live camera reads a softly focused ${shape} code with ${colors ? "custom" : "default"} colors`, () => {
    const camera = new SpaceCamera(), g = screen(), frames = patterns(id);
    const video = { videoWidth: N, videoHeight: N, readyState: 2 };
    let data, result;
    const scratch = {
      width: N, height: N,
      getContext: () => ({ drawImage() {}, getImageData: () => ({ data }) }),
    };
    for (let i = 0; i < 30; i++) {
      const t = i / 30;
      draw(g, frames, { ...DEFAULT, shape, colors }, 1.19 + t);
      data = filmColor(g.pixels, Math.round(4 * Math.sin(5 * t)), Math.round(3 * Math.cos(4 * t)));
      result = camera.poll(video, scratch, t * 1000);
      if (result?.key) break;
    }
    assert.equal(result?.key, id);
  });
}

test("custom gradients and backgrounds preserve the ID in all looks", () => {
  const colors = customColors;
  const g = screen(), frames = patterns(id);
  for (const shape of SHAPES) {
    const design = { ...DEFAULT, shape, colors };
    draw(g, frames, design, 1);
    const background = colors[shape].background.slice(1).match(/../g).map(hex => parseInt(hex, 16));
    assert.deepEqual([...g.pixels.slice(0, 4)], [...background, 255]);
    assert.equal(lowContrast(colors[shape]), false);
    assert.notEqual(scan({}, design), null);
  }
});

test("black dots on white are retained even with Night and Sphere geometry", () => {
  for (const shape of ["Night", "Sphere"]) {
    const colors = { [shape]: { start: "#000000", end: "#000000", background: "#ffffff" } };
    assert.notEqual(scan({}, { shape, colors }), null);
  }
});

test("the gradient spans both selected colors and reset restores the original drawing", () => {
  const g = screen(), frames = patterns(id);
  draw(g, frames, DEFAULT, 1);
  const original = g.pixels.slice();
  const colors = { Cloud: { start: "#ff0000", end: "#00ff00", background: "#000000" } };
  draw(g, frames, { ...DEFAULT, colors }, 1);
  let red = false, green = false;
  for (let i = 0; i < g.pixels.length; i += 4) {
    if (g.pixels[i] > 240) red = true;
    if (g.pixels[i + 1] > 240) green = true;
  }
  assert.ok(red && green);
  draw(g, frames, { ...DEFAULT, colors: {} }, 1);
  assert.deepEqual(g.pixels, original);
});

test("warn about faint dots and gradients crossing the background brightness", () => {
  for (const palette of Object.values(PALETTES)) assert.equal(lowContrast(palette), false);
  assert.ok(lowContrast({ start: "#000000", end: "#ffffff", background: "#888888" }));
  assert.ok(lowContrast({ start: "#bbbbbb", end: "#eeeeee", background: "#ffffff" }));
});

test("asking for more patterns waits until that many agree", () => {
  const times = [2, 3, 4].map(need => scan({}, { need }));
  assert.ok(times.every(time => time !== null && time < 1.2), String(times));
  assert.ok(times[0] < times[1] && times[1] < times[2], String(times));
});

test("a pattern seen twice, or from another ID, does not count as agreement", () => {
  const reader = new SpaceReader(3);
  const see = (key, index, slot) => reader.collect({ ...parsePattern(patterns(key)[index].map(bit => bit ^ (index & 1))), start: slot * 125 }, slot * 125);
  assert.deepEqual(see(id, 0, 0), { id: null, count: 1 });
  assert.deepEqual(see(id, 1, 1), { id, count: 2 });
  assert.deepEqual(see(id, 1, 9), { id, count: 2 });
  assert.equal(see("0123456789abcdef", 2, 10).count, 1);
  assert.deepEqual(see(id, 2, 10), { id, count: 3 });
});

test("a still picture is never read", () => {
  for (const start of [0.2, 0.5, 1.4]) assert.equal(scan({}, { freeze: true, seconds: 3, start }), null);
});

test("an Orbit code is not mistaken for a Space code", () => {
  assert.equal(scan({}, { frames: driftPhases(id + id), render: drawOrbit, shape: "Cloud", seconds: 3 }), null);
});

test("an empty, noisy view gives nothing", () => {
  const reader = new SpaceReader(), rand = random(3);
  for (let i = 0; i < 30; i++) assert.equal(reader.push(Uint8Array.from({ length: N * N }, () => 256 * rand()), N, i * 33), null);
});
