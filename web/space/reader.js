// Space reader. It follows the light in 64 spots of the moving surface and
// turns it back into the ID.
//
//  1. Pose: the outline of the surface gives its place, size, turn and tilt.
//  2. Light: the dots of a spot grow and brighten while its bit is 1 and
//     shrink and dim while it is 0. One number per spot and frame is enough.
//  3. Slots: a pattern lasts SLOT_MS. The camera does not know when patterns
//     start, so CLOCKS possible starts are followed side by side. In each, a
//     line is fitted through the light of every frame of the slot, which
//     uses all of them rather than one pair.
//  4. Repeats: the display plays its patterns and then the same patterns
//     reversed. Slots showing the same pattern are added up, so a poor image
//     gets clearer with time instead of waiting for one lucky pair.
//  5. Two different patterns with a valid checksum, from the same ID and in
//     the right order in time, give the ID. The reader can be asked to see
//     more of them (`need`) agree on it first.
import { FLOW } from "./field.js";
import { locate } from "./pose.js";
import { CELLS, MIN_PATTERNS, PATTERNS, SLOT_MS, parsePattern, recover } from "./format.js";

const CLOCKS = 8;
const SPOT = 0.095; // radius of a spot, in surface radii
const CYCLE = 2 * PATTERNS; // slots until the display repeats exactly
const KEEP_MS = 4000; // how long a pattern waits for a second one
const LOST_MS = 500; // without the surface for this long, start over
const FADE = 0.75; // weight of older repeats
const AGREE = 0.3; // how alike two repeats of one pattern are at least
const FLIPS = 5; // least certain spots to try the other way

// Seen from an angle, the middle of the surface moves towards its far side
// while the outline keeps its shape, so the outline cannot tell. If the
// straight view does not read soon, these leans are followed as well.
const PATIENCE_MS = 120;
const LEANS = [[0, 0], ...Array.from({ length: 6 }, (_, i) => [0.075 * Math.cos(i * Math.PI / 3), 0.075 * Math.sin(i * Math.PI / 3)])];

/** Mean light in each of the 64 spots, following the pose of the surface. */
export function spots(gray, n, pose, [leanX, leanY] = LEANS[0], out = new Float32Array(CELLS)) {
  const { x: px, y: py, r, angle, aspect, shear } = pose;
  const c = Math.cos(angle) * r, s = Math.sin(angle) * r;
  const xx = c * (1 + aspect) + s * shear, xy = -s * (1 + aspect) + c * shear;
  const yx = s * (1 - aspect) + c * shear, yy = c * (1 - aspect) - s * shear;
  const half = Math.max(3, r * SPOT), limit = half * half;
  for (let j = 0; j < CELLS; j++) {
    const inner = 1 - FLOW[j].x ** 2 - FLOW[j].y ** 2;
    const cx = px + FLOW[j].x * xx + FLOW[j].y * xy + leanX * r * inner;
    const cy = py + FLOW[j].x * yx + FLOW[j].y * yy + leanY * r * inner;
    if (cx < half || cy < half || cx > n - 1 - half || cy > n - 1 - half) return null;
    let sum = 0, weight = 0;
    for (let v = Math.ceil(cy - half); v <= cy + half; v++) {
      const dy = (v - cy) ** 2, row = v * n;
      for (let u = Math.ceil(cx - half); u <= cx + half; u++) {
        const d = 1 - ((u - cx) ** 2 + dy) / limit;
        if (d <= 0) continue;
        const w = d < 0.5 ? 2 * d : 1;
        sum += w * gray[row + u];
        weight += w;
      }
    }
    out[j] = Math.log(sum / weight + 2);
  }
  return out;
}

const sorted = new Float32Array(CELLS);
/**
 * Bits from 64 slopes: split them into a rising and a falling half, then try
 * the checksum as read and with each of the least certain spots flipped.
 */
export function decide(slopes) {
  sorted.set(slopes);
  sorted.sort();
  let lo = sorted[12], hi = sorted[51];
  for (let i = 0; i < 3; i++) {
    const mid = (lo + hi) / 2;
    let split = 0;
    while (split < CELLS && sorted[split] < mid) split++;
    lo = sorted[split >> 1];
    hi = sorted[(CELLS + split) >> 1];
  }
  const mid = (lo + hi) / 2;
  const bits = Array.from(slopes, v => Number(v > mid));
  const first = parsePattern(bits);
  if (first) return first;
  const weak = Array.from(slopes.keys()).sort((a, b) => Math.abs(slopes[a] - mid) - Math.abs(slopes[b] - mid));
  for (let i = 0; i < FLIPS; i++) {
    bits[weak[i]] ^= 1;
    const found = parsePattern(bits);
    bits[weak[i]] ^= 1;
    if (found) return found;
  }
  return null;
}

// Evidence for one guess of when patterns start.
class Clock {
  constructor(offset) {
    this.offset = offset;
    this.slot = -1;
    this.frames = [];
    this.sums = Array.from({ length: PATTERNS }, () => new Float32Array(CELLS));
    this.weights = new Float32Array(PATTERNS);
    this.slopes = new Float32Array(CELLS);
  }

  /** Forget the frames of the open slot, keep what earlier slots showed. */
  cut() {
    this.frames = [];
  }

  // Least squares over the frames of the slot, on top of earlier repeats.
  // With `fresh`, over this slot alone.
  fit(fresh = false) {
    const { frames, slopes } = this;
    let mean = 0;
    for (const f of frames) mean += f.at / frames.length;
    const place = (this.slot % CYCLE + CYCLE) % CYCLE, k = place % PATTERNS, sign = place < PATTERNS ? 1 : -1;
    const old = this.sums[k];
    let weight = 0;
    for (let j = 0; j < CELLS; j++) slopes[j] = fresh ? 0 : sign * old[j];
    for (const { at, light } of frames) {
      const d = at - mean;
      weight += d * d;
      for (let j = 0; j < CELLS; j++) slopes[j] += d * light[j];
    }
    return { k, sign, weight };
  }

  close() {
    if (this.frames.length < 2) return;
    const { k, sign, weight } = this.fit(true);
    // The display may have moved on to its next code. Then the earlier
    // repeats disagree with this slot and would only blur what follows.
    const old = this.sums[k];
    let same = 0, a = 0, b = 0, level = 0;
    for (const v of this.slopes) level += v / CELLS;
    for (let j = 0; j < CELLS; j++) {
      const now = sign * (this.slopes[j] - level);
      same += now * old[j];
      a += now * now;
      b += old[j] * old[j];
    }
    const keep = same > AGREE * Math.sqrt(a * b);
    if (keep) for (let j = 0; j < CELLS; j++) this.slopes[j] += sign * old[j];
    // Common brightness changes (exposure) say nothing about the pattern.
    let mean = 0;
    for (const v of this.slopes) mean += v / CELLS;
    for (let j = 0; j < CELLS; j++) this.sums[k][j] = FADE * sign * (this.slopes[j] - mean);
    this.weights[k] = FADE * ((keep ? this.weights[k] : 0) + weight);
  }

  push(now, light) {
    const time = (now - this.offset) / SLOT_MS, slot = Math.floor(time);
    if (slot !== this.slot) {
      this.close();
      this.slot = slot;
      this.frames = [];
    }
    this.frames.push({ at: time - slot, light });
    if (this.frames.length < 2) return null;
    const { weight } = this.fit();
    // Two frames closer than about 30 ms hardly differ.
    if (weight < 0.03) return null;
    let found = decide(this.slopes);
    if (!found && weight >= 0.1) {
      this.fit(true);
      found = decide(this.slopes);
    }
    if (found) found.start = this.offset + slot * SLOT_MS;
    return found;
  }
}

export class SpaceReader {
  /** `need`: how many different patterns must agree on an ID, 2 to 4. */
  constructor(need = MIN_PATTERNS) {
    this.need = need;
    this.reset();
  }

  reset() {
    this.views = LEANS.map(lean => ({ lean, clocks: Array.from({ length: CLOCKS }, (_, i) => new Clock(i * SLOT_MS / CLOCKS)) }));
    this.since = null;
    this.packets = [];
    this.seen = -Infinity;
    this.detected = -Infinity;
    this.pose = null;
    this.target = null;
  }

  /** The view changed scale: light before and after it cannot be compared. */
  cut() {
    for (const { clocks } of this.views) for (const clock of clocks) clock.cut();
  }

  /** Feed a raw grayscale frame, or the modified frame and pose from locate(). */
  push(gray, n, now, pose = locate(gray, n)) {
    if (now - this.seen > LOST_MS) this.reset();
    this.pose = pose;
    if (!pose) {
      if (now - this.detected > 450) this.target = null;
      return null;
    }
    this.seen = now;
    this.since ??= now;
    const patient = now - this.since < PATIENCE_MS;
    let result = null;
    for (const { lean, clocks } of patient ? this.views.slice(0, 1) : this.views) {
      const light = spots(gray, n, pose, lean);
      if (!light) continue;
      for (const clock of clocks) {
        const packet = clock.push(now, light);
        if (!packet) continue;
        this.detected = now;
        this.target = pose;
        const { id, count } = this.collect(packet, now);
        if (count >= this.need) return { key: id, count, total: this.need };
        result = { key: null, count: Math.max(count, result?.count ?? 0), total: this.need };
      }
    }
    return result;
  }

  /** Keep a pattern. Returns {id, count}: the ID it supports and how many different patterns agree. */
  collect(packet, now) {
    this.packets = this.packets.filter(old => now - old.now < KEEP_MS);
    packet.now = now;
    // Where in the display's cycle the slot of this pattern began.
    // The display reverses every other pattern, and all of them on the
    // second half of the cycle (see travel.js).
    const second = packet.inverted ^ (packet.index & 1);
    packet.phase = packet.start - (packet.index + PATTERNS * second) * SLOT_MS;
    const agree = new Map(); // ID -> numbers of the patterns behind it
    for (const old of this.packets) {
      const cycle = CYCLE * SLOT_MS;
      const drift = ((packet.phase - old.phase) % cycle + 1.5 * cycle) % cycle - cycle / 2;
      if (Math.abs(drift) > 0.6 * SLOT_MS) continue;
      const id = recover(packet, old);
      if (!id) continue;
      if (!agree.has(id)) agree.set(id, new Set([packet.index]));
      agree.get(id).add(old.index);
    }
    if (!this.packets.some(old => old.index === packet.index && old.group === packet.group && old.start === packet.start)) this.packets.push(packet);
    let best = { id: null, count: 1 };
    for (const [id, seen] of agree) if (seen.size > best.count) best = { id, count: seen.size };
    return best;
  }
}
