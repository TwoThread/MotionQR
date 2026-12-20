import { crc, COUNT } from "./format.js";

// Map square coordinates onto a soft, curved patch of the projected cloth.
// The scanner uses the inverse mapping to sample the same particle groups.
export const FIELD_SIZE = 940;
export const FIELD_RADIUS = 242;
const WIDTH = 4.56;
export const SITES = Array.from({ length: 64 }, (_, i) => {
  const x = ((i & 7) - 3.5) / WIDTH, y = ((i >> 3) - 3.5) / WIDTH;
  return [x * Math.sqrt(1 - y * y / 2), y * Math.sqrt(1 - x * x / 2)];
});

export function siteIndex(x, y) {
  const d = x * x - y * y;
  const root = Math.SQRT2;
  const u = (Math.sqrt(2 + d + 2 * root * x) - Math.sqrt(2 + d - 2 * root * x)) / 2;
  const v = (Math.sqrt(2 - d + 2 * root * y) - Math.sqrt(2 - d - 2 * root * y)) / 2;
  const index = q => Math.max(0, Math.min(7, Math.floor(4 + q * WIDTH)));
  return index(u) + 8 * index(v);
}

// Each phase carries two ID bytes, a shared 24-bit group and a 21-bit check.
function checksum(group, phase, a, b) {
  return crc([group >>> 16, (group >>> 8) & 255, group & 255, phase, a, b]) & 0x1fffff;
}

export function meshPhases(id) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error("Invalid Orbit ID");
  const bytes = Uint8Array.from(id.match(/../g), v => parseInt(v, 16));
  const group = crc(bytes) & 0xffffff;
  return Array.from({ length: COUNT }, (_, phase) => {
    const a = bytes[phase * 2], b = bytes[phase * 2 + 1];
    const tag = (phase << 21) | checksum(group, phase, a, b);
    const packet = [a, b, group >>> 16, group >>> 8, group, tag >>> 16, tag >>> 8, tag];
    return Array.from({ length: 64 }, (_, j) => {
      const k = (j * 29) & 63;
      return (packet[k >> 3] >> (k & 7)) & 1;
    });
  });
}

export function parseMesh(bits) {
  const bytes = new Uint8Array(8);
  for (let j = 0; j < 64; j++) {
    const k = (j * 29) & 63;
    bytes[k >> 3] |= bits[j] << (k & 7);
  }
  const [a, b, hi, mid, lo, tag, m, l] = bytes;
  const phase = tag >> 5, group = (hi << 16) | (mid << 8) | lo;
  if (checksum(group, phase, a, b) !== (((tag & 31) << 16) | (m << 8) | l)) return null;
  return { total: COUNT, phase, group, part: [a, b], mesh: true };
}
