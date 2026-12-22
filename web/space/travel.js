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

export function travel(frames, seconds, out, balanced = false) {
  if (!paths.has(frames)) paths.set(frames, trajectory(frames));
  const steps = paths.get(frames), tick = seconds * PATTERNS_PER_SECOND;
  const i = Math.floor(tick) % steps.length, u = tick % 1;
  const { start, velocity } = steps[i];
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
  const neighbor = steps[(i + (u < 0.5 ? steps.length - 1 : 1)) % steps.length].velocity;
  const width = 0.38, bend = Math.max(0, width - Math.min(u, 1 - u)) ** 2 / (4 * width);
  for (let j = 0; j < 64; j++) {
    const curve = (velocity[j] - neighbor[j]) * bend * (u < 0.5 ? 1 : -1);
    out[j] = 5.5 * (start[j] + u * velocity[j] + curve);
  }
}
