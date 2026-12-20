import { parseDrift } from "./drift-format.js";
import { SITES, FIELD_RADIUS, FIELD_SIZE, parseMesh } from "./mesh-format.js";

// Compare local particle positions between two grayscale images. A horizontal
// camera pan shifts both clusters together, so classify relative to the gap
// between the two dominant displacements rather than a fixed zero.
function displacement(prev, next, n, x, y, half, vertical, fine = false) {
  const errors = fine ? [] : null;
  let best = Infinity, shift = 0;
  for (let dx = -4; dx <= 4; dx++) {
    let error = 0;
    const offset = dx + vertical * n;
    for (let row = -half; row <= half; row++) {
      let p = (y + row) * n + x - half;
      for (let i = 0; i <= 2 * half; i++, p++) {
        error += Math.abs(prev[p] - next[p + offset]);
      }
      if (!fine && error >= best) break;
    }
    if (fine) errors.push(error);
    if (error < best) { best = error; shift = dx; }
  }
  if (fine && Math.abs(shift) < 4) {
    const left = errors[shift + 3], right = errors[shift + 5];
    shift += (left - right) / (2 * (left + right - 2 * best) || 1);
  }
  return shift;
}

function decodeShifts(shifts, group) {
  const sorted = shifts.slice().sort((a, b) => a - b);
  const low = sorted[10], high = sorted[53];
  if (high - low < 0.63) return null;
  const mid = (low + high) / 2;
  const bits = shifts.map(dx => Number(dx > mid));
  const packet = parseDrift(bits, group);
  if (packet) return packet;
  if (group != null && group < 2048) {
    // A blurred patch is most ambiguous near the midpoint. Try just
    // the weakest votes, requiring a match to the established group.
    const weak = shifts.map((dx, j) => ({ j, margin: Math.abs(dx - mid) }));
    weak.sort((a, b) => a.margin - b.margin);
    for (const { j, margin } of weak.slice(0, 4)) {
      if (margin > (high - low) * 0.24) break;
      bits[j] ^= 1;
      const corrected = parseDrift(bits, group);
      bits[j] ^= 1;
      if (corrected?.group === group) return corrected;
    }
  }
  let frame = parseMesh(bits);
  if (frame) return frame;
  // Every phase repeats the group bytes. Once a phase has passed its
  // check, use this repetition to repair a few shaky reference patches.
  if (group != null) {
    const reference = [group >>> 16, group >>> 8, group];
    let corrected = 0;
    for (let j = 0; j < 64; j++) {
      const k = (j * 29) & 63;
      if (k < 16 || k >= 40) continue;
      const bit = (reference[(k >> 3) - 2] >> (k & 7)) & 1;
      if (bit !== bits[j]) { corrected++; bits[j] = bit; }
    }
    if (corrected > 4) return null;
    if (corrected && (frame = parseMesh(bits))) return frame;
  }
  // One patch can sit on a moving fold. Retry one observation
  // at a time, retaining the packet check and final assembled ID check.
  for (let i = 0; i < bits.length; i++) {
    bits[i] ^= 1;
    frame = parseMesh(bits);
    if (frame) return frame;
    bits[i] ^= 1;
  }
  return null;
}

export function readDrift(prev, next, n, scale = 1, vertical = 0, group) {
  if (!prev || prev.length !== next.length) return null;
  const r = n * FIELD_RADIUS / FIELD_SIZE * scale;
  const shifts = SITES.map(([x, y]) => displacement(prev, next, n, Math.round(n / 2 + r * x),
    Math.round(n / 2 + r * y), Math.floor(r * (0.074 - 0.04 * Math.abs(x * y))), vertical, true));
  const frame = decodeShifts(shifts, group);
  return frame ? { ...frame, drift: true } : null;
}

// The edge of a dark canvas on a brighter surround gives an inexpensive
// estimate of scale, centre and rotation. Fit the four sides away from
// the rounded corners. Video without a visible edge uses motion alone.
function displayPose(gray, n) {
  const center = Math.floor(n / 2), step = Math.round(n / 16);
  function edge(horizontal, sign) {
    let sum = 0, slope = 0;
    for (let i = -2; i <= 2; i++) {
      const origin = center * (n + 1) + i * step * (horizontal ? n : 1);
      const stride = sign * (horizontal ? 1 : n);
      const min = Math.floor(n * 0.25);
      let d = center - 6;
      for (; d > min; d--) {
        const p = origin + d * stride;
        if (gray[p] >= 28) continue;
        // Average across the edge to distinguish the dark studio page
        // from the black canvas even with camera noise and soft focus.
        const inside = gray[p] + gray[p - stride] + gray[p - 2 * stride];
        const outside = gray[p + 2 * stride] + gray[p + 3 * stride] + gray[p + 4 * stride];
        if (outside - inside > 18) break;
      }
      if (d <= min) return null;
      sum += d;
      slope += i * d;
    }
    return [sign * sum / 5, sign * slope / (10 * step)];
  }
  const left = edge(true, -1), right = edge(true, 1);
  const top = edge(false, -1), bottom = edge(false, 1);
  if (!left || !right || !top || !bottom) return null;
  const width = right[0] - left[0], height = bottom[0] - top[0];
  if (Math.abs(width - height) > n * 0.09) return null;
  const dx = (left[0] + right[0]) / 2, dy = (top[0] + bottom[0]) / 2;
  const tiltX = (top[1] + bottom[1]) / 2, tiltY = (left[1] + right[1]) / 2;
  if (Math.abs(tiltX) > 0.3 || Math.abs(tiltY) > 0.3) return null;
  const factor = FIELD_RADIUS / FIELD_SIZE / (1 - tiltX * tiltY);
  return {
    cx: center + dx + tiltY * dy, cy: center + dy + tiltX * dx,
    rx: width * factor, ry: height * factor, tiltX, tiltY
  };
}

// For a hand-held capture the display may not line up with the crop. Find
// the common vertical shift first, then measure horizontal travel on a small
// grid. Search this field for the position and scale of the code, without
// drawing or detecting any fixed markers.
export function cameraDrift(prev, next, n, group, tracking = {}) {
  if (!prev) return null;
  const center = Math.floor(n / 2);
  let vertical = 0, best = Infinity;
  const errors = [];
  for (let dy = -2; dy <= 2; dy++) {
    let score = 0;
    for (let y = center - 70; y < center + 70; y += 10) {
      for (let x = center - 70; x < center + 70; x += 10) {
        const p = y * n + x;
        let min = Infinity;
        for (let shift = -3; shift <= 3; shift++) {
          const q = p + n * dy + shift;
          const diff = Math.abs(prev[p] - next[q]) + Math.abs(prev[p + 1] - next[q + 1])
            + Math.abs(prev[p + n] - next[q + n]) + Math.abs(prev[p + n + 1] - next[q + n + 1]);
          min = Math.min(min, diff);
        }
        score += min;
      }
    }
    errors.push(score);
    if (score < best) { best = score; vertical = dy; }
  }
  if (Math.abs(vertical) < 2) {
    const left = errors[vertical + 1], right = errors[vertical + 3];
    const fraction = (left - right) / (2 * (left + right - 2 * best) || 1);
    if (Math.abs(fraction) > 0.10) {
      const offset = Math.sign(fraction) * n;
      const aligned = new Uint8Array(next.length);
      for (let p = n; p < next.length - n; p++) {
        aligned[p] = next[p] + Math.abs(fraction) * (next[p + offset] - next[p]);
      }
      next = aligned;
    }
  }
  function sample({ cx, cy, rx, ry, tiltX, tiltY }) {
    const shifts = SITES.map(([x, y]) => displacement(prev, next, n,
      Math.round(cx + rx * x + ry * tiltY * y), Math.round(cy + ry * y + rx * tiltX * x),
      Math.floor(rx * (0.073 - 0.039 * Math.abs(x * y))), vertical, true));
    const frame = decodeShifts(shifts, group);
    if (frame) return { ...frame, drift: true };
  }
  const screen = displayPose(prev, n);
  if (screen) {
    const frame = sample(screen);
    if (frame) return frame;
  }
  // Reuse a validated pose while the phone is steady. Reacquire on
  // failure so movement between frames cannot strand the reader.
  if (tracking.pose) {
    const frame = sample(tracking.pose);
    if (frame) return frame;
  }
  const step = 4, w = Math.floor(n / step), flow = new Int8Array(w * w);
  const histogram = new Uint16Array(9);
  for (let j = Math.floor(w / 5); j < 4 * w / 5; j++) {
    for (let i = Math.floor(w / 5); i < 4 * w / 5; i++) {
      const dx = displacement(prev, next, n, i * step, j * step, 3, vertical);
      flow[j * w + i] = dx;
      if (Math.hypot(i - w / 2, j - w / 2) < 0.16 * w) histogram[dx + 4]++;
    }
  }
  // Estimate the common horizontal pan from the two motion peaks.
  let peak = 0, pan = 0;
  for (let i = 0; i < 9; i++) for (let j = i + 1; j < 9; j++) {
    const score = histogram[i] * histogram[j];
    if (score > peak) { peak = score; pan = (i + j) / 2 - 4; }
  }
  if (!peak) return null;
  const sites = new Int32Array(64);
  const candidates = [];
  const votes = Int8Array.from(flow, dx => Math.sign(dx - pan));
  const agreement = new Uint8Array(flow.length);
  for (let p = w + 1; p < flow.length - w - 1; p++) {
    agreement[p] = Math.abs(votes[p] + votes[p - 1] + votes[p + 1] + votes[p - w] + votes[p + w]
      + votes[p - w - 1] + votes[p - w + 1] + votes[p + w - 1] + votes[p + w + 1]);
  }
  for (const scale of [0.8, 0.88, 0.72, 0.96, 0.64]) {
    const r = w * scale * FIELD_RADIUS / FIELD_SIZE;
    for (const angle of [0, 0.085, -0.085]) {
      const c = Math.cos(angle), s = Math.sin(angle);
      for (let j = 0; j < 64; j++) {
        const [x, y] = SITES[j];
        sites[j] = Math.round(r * (c * x - s * y)) + w * Math.round(r * (c * y + s * x));
      }
      let highest = 0, position = 0;
      for (let y = -6; y <= 6; y++) for (let x = -6; x <= 6; x++) {
        const offset = (w / 2 + y) * w + w / 2 + x;
        let score = 0;
        for (let k = 0; k < 64; k++) score += agreement[sites[k] + offset];
        if (score > highest) { highest = score; position = offset; }
      }
      if (highest > 355) candidates.push({ position, score: highest, r, c, s });
    }
  }
  for (const {position, r, c, s} of candidates.sort((a, b) => b.score - a.score).slice(0, 4)) {
    const cx = (position % w) * step, cy = Math.floor(position / w) * step;
    const pose = { cx, cy, rx: r * step * c, ry: r * step * c, tiltX: s / c, tiltY: -s / c };
    const frame = sample(pose);
    if (frame) {
      tracking.pose = pose;
      return frame;
    }
  }
  return null;
}
