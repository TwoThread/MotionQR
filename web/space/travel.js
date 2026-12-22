import { PATTERNS_PER_SECOND } from "./format.js";

const paths = new WeakMap();

// Integrate velocity, reversing the entire message on the second pass.
// Every particle returns to its starting point without a position reset.
function trajectory(frames) {
  // Alternate polarity to bound travel in the repeated group bits.
  const invert = bits => bits.map(bit => 1 - bit);
  const forward = frames.map((bits, i) => i % 2 ? invert(bits) : bits);
  const steps = [...forward, ...forward.map(invert)];
  const offset = new Float32Array(64);
  for (const bits of forward) {
    for (let j = 0; j < 64; j++) offset[j] -= bits[j] - 0.5;
  }
  return steps.map(bits => {
    const start = offset.slice();
    const velocity = bits.map(bit => bit ? 1 : -1);
    for (let j = 0; j < 64; j++) offset[j] += velocity[j];
    return { start, velocity };
  });
}

function stepsOf(frames) {
  if (!paths.has(frames)) paths.set(frames, trajectory(frames));
  return paths.get(frames);
}
const stepAt = (frames, slot) => {
  const steps = stepsOf(frames);
  return steps[(slot + steps.length) % steps.length];
};

const GLIDE = 16; // patterns over which the dots settle into a new code's place

/**
 * One code after another on the same dots. Pass it to draw() in place of the
 * patterns of an ID. A new code takes over between two patterns, like any
 * next pattern, so there is nothing to see and it can be read at once. Where
 * its path runs elsewhere, the dots glide there while they carry it.
 */
export class Stream {
  constructor(frames) {
    this.frames = this.origin = frames; // the body keeps the first code's turn and waves
    this.before = null; // { frames, until }
    this.after = null; // { frames, from }
    this.glides = []; // { from, by }
  }

  /** Continue with `frames`. `seconds` is the time of the next drawing. */
  change(frames, seconds) {
    // Around its end a pattern already bends towards the one that follows.
    this.after = { frames, from: Math.ceil(seconds * PATTERNS_PER_SECOND + 0.4) };
  }

  advance(slot) {
    const { after, frames } = this;
    if (after && slot >= after.from) {
      const old = stepAt(frames, after.from).start, next = stepAt(after.frames, after.from).start;
      this.glides.push({ from: after.from, by: old.map((v, j) => v - next[j]) });
      this.before = { frames, until: after.from };
      this.frames = after.frames;
      this.after = null;
    }
    this.glides = this.glides.filter(({ from }) => slot < from + GLIDE);
  }

  at(slot) {
    const { before, after, frames } = this;
    return stepAt(before && slot < before.until ? before.frames : after && slot >= after.from ? after.frames : frames, slot);
  }
}

/** Where the dots of each spot are. `frames`: patterns of an ID, or a Stream. */
export function travel(frames, seconds, out, balanced = false) {
  const tick = seconds * PATTERNS_PER_SECOND, slot = Math.floor(tick), u = tick - slot;
  const stream = frames instanceof Stream ? frames : null;
  stream?.advance(slot);
  const at = i => (stream ? stream.at(i) : stepAt(frames, i));
  const { start, velocity } = at(slot);
  if (balanced) {
    // Sphere encodes the slope in light and dot size. Return to neutral
    // at each boundary so consecutive bits can't build up a visible patch.
    // Flatten the peaks so a camera has time to sample both halves.
    const pulse = -Math.tanh(1.8 * Math.sin(2 * Math.PI * u)) / Math.tanh(1.8);
    for (let j = 0; j < 64; j++) out[j] = velocity[j] * pulse;
    return;
  }
  // For moving particles, round each corner with a quadratic arc tangent
  // to both adjoining segments.
  const neighbor = at(slot + (u < 0.5 ? -1 : 1)).velocity;
  const width = 0.38, bend = Math.max(0, width - Math.min(u, 1 - u)) ** 2 / (4 * width);
  for (let j = 0; j < 64; j++) {
    const curve = (velocity[j] - neighbor[j]) * bend * (u < 0.5 ? 1 : -1);
    out[j] = 5.5 * (start[j] + u * velocity[j] + curve);
  }
  for (const { from, by } of stream?.glides ?? []) {
    const p = (tick - from) / GLIDE, left = 1 - p * p * (3 - 2 * p);
    for (let j = 0; j < 64; j++) out[j] += 5.5 * left * by[j];
  }
}
