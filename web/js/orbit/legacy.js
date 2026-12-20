// Read-only support for earlier Orbit videos.
import { CELLS, COUNT, crc } from "./format.js";
const ANCHOR = 315;
export const SYNC = Array.from({ length: 32 }, (_, i) => (0x9a42bb1f >>> (31 - i)) & 1);

function packet(group, phase, hi, lo) {
  const check = crc([group >>> 24, group >>> 16 & 255, group >>> 8 & 255, group & 255, phase, hi, lo]);
  return (phase << 29) | (hi << 21) | (lo << 13) | (check & 0x1fff);
}

// The optical reader aligns each ring to the sync lane before parsing.
export function parseFixedPhase(bits) {
  if (bits.length !== 128 || SYNC.some((b, i) => b !== bits[96 + i])) return null;
  const read = start => bits.slice(start, start + 32).reduce((v, bit) => v * 2 + bit, 0);
  if (read(64) !== crc(bits.slice(32, 64))) return null;
  const group = read(32), data = read(0);
  const phase = data >>> 29, hi = data >>> 21 & 255, lo = data >>> 13 & 255;
  if ((packet(group, phase, hi, lo) >>> 0) !== data) return null;
  return { total: COUNT, phase, group, part: [hi, lo] };
}

// Try the four possible choices of top-left anchor. Staggered lanes remain
// aligned after each quarter turn.
function parsePhase(bits) {
  if (bits.length !== 128) return null;
  for (let turn = 0; turn < 4; turn++) {
    const buf = new Uint8Array(16);
    for (let i = 0; i < 128; i++) {
      const j = (i & ~31) + ((i + turn * 8) % 32);
      buf[i >> 3] |= bits[j] << (7 - i % 8);
    }
    if ((buf[0] & 254) !== 0xd4 || crc(buf.subarray(0, 12)) !== new DataView(buf.buffer).getUint32(12)) continue;
    return { total: 2, phase: buf[0] & 1, group: (buf[1] << 16) | (buf[2] << 8) | buf[3], part: buf.slice(4, 12) };
  }
  return null;
}


// Search the square camera crop for bright islands surrounded by a dark
// moat and a continuous white rim. Reject individual data marks and clutter.
function anchors(gray, n, cutoff) {
  const seen = new Uint8Array(gray.length);
  const queue = new Int32Array(gray.length);
  const found = [];
  const neighbours = [-1, 1, -n, n];
  for (let i = n; i < gray.length - n; i++) {
    if (seen[i] || gray[i] < cutoff) continue;
    let end = 1, sx = 0, sy = 0;
    seen[i] = 1;
    queue[0] = i;
    for (let j = 0; j < end; j++) {
      const p = queue[j];
      sx += p % n;
      sy += Math.floor(p / n);
      for (const d of neighbours) {
        const q = p + d;
        if (!seen[q] && gray[q] >= cutoff) {
          seen[q] = 1;
          queue[end++] = q;
        }
      }
    }
    const r = Math.sqrt(end / Math.PI);
    if (r < n * 0.005 || r > n * 0.028) continue;
    const x = sx / end, y = sy / end;
    if (gray[Math.round(y) * n + Math.round(x)] < cutoff) continue;
    let score = 0;
    for (let j = 0; j < 16; j++) {
      const u = r * Math.cos(Math.PI * j / 8), v = r * Math.sin(Math.PI * j / 8);
      const at = k => gray[Math.round(y + k * v) * n + Math.round(x + k * u)] || 0;
      if (at(1.52) < cutoff && Math.max(at(2), at(2.32), at(2.64)) >= cutoff) score++;
    }
    if (score >= 12) found.push({ x, y, r, score });
  }
  return found;
}

// Project a unit square onto the four observed corners, allowing the
// display to be slightly tilted relative to the camera.
function project([a, b, c, d]) {
  const dx = a.x - b.x + c.x - d.x, dy = a.y - b.y + c.y - d.y;
  const bx = b.x - c.x, by = b.y - c.y, ax = d.x - c.x, ay = d.y - c.y;
  const det = bx * ay - ax * by;
  const g = (dx * ay - ax * dy) / det, h = (bx * dy - dx * by) / det;
  return ({ x, y }) => {
    const u = 0.5 + x / (2 * ANCHOR), v = 0.5 + y / (2 * ANCHOR);
    const w = 1 + g * u + h * v;
    return ["x", "y"].map(k => Math.round((a[k] + ((1 + g) * b[k] - a[k]) * u
      + ((1 + h) * d[k] - a[k]) * v) / w));
  };
}

export function readLegacy(gray, n) {
  for (const cutoff of [148, 105, 188]) {
    const candidates = anchors(gray, n, cutoff);
    if (candidates.length < 4) continue;
    // The viewfinder asks the user to centre the artwork and fill the frame.
    const corners = candidates.sort((a, b) => b.score - a.score || b.r - a.r).slice(0, 4);
    const cx = corners.reduce((s, p) => s + p.x / 4, 0);
    const cy = corners.reduce((s, p) => s + p.y / 4, 0);
    corners.sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
    if (corners.some((p, i) => {
      const next = corners[(i + 1) % 4];
      return Math.hypot(p.x - next.x, p.y - next.y) < n * 0.22;
    })) continue;
    const map = project(corners);
    const levels = CELLS.map(cell => {
      const [x, y] = map(cell);
      const i = y * n + x;
      return (gray[i] + gray[i + 1] + gray[i - 1] + gray[i - n] + gray[i + n]) / 5;
    });
    const lo = Math.min(...levels), hi = Math.max(...levels);
    if (hi - lo < 48) continue;
    for (const fraction of [0.45, 0.32, 0.6]) {
      const frame = parsePhase(levels.map(v => Number(v > lo + (hi - lo) * fraction)));
      if (frame) return frame;
    }
  }
  return null;
}
