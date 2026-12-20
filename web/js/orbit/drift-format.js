import { crc } from "./crc.js";

export const PATTERNS_PER_SECOND = 8;
const GROUP_MASK = 0x7ff;
const CHECK_MASK = 0x3ffff;

// Two parity words protect four 32-bit data words. Work on the four
// bytes independently in GF(256), with polynomial x^8+x^4+x^3+x^2+1.
function multiply(a, b) {
  let result = 0;
  while (b) {
    if (b & 1) result ^= a;
    b >>>= 1;
    a = (a << 1) ^ (a & 128 ? 0x11d : 0);
  }
  return result;
}

function parity(words, weighted) {
  return Array.from({ length: 4 }, (_, byte) => words.reduce((sum, word, i) =>
    sum ^ multiply(word[byte], weighted ? 1 << i : 1), 0));
}

// 32 data bits, 3 phase bits, 11 group bits and an 18-bit packet check.
// Scatter adjacent bits across the mesh, with a fixed scrambling mask
// to avoid coherent motion even on payloads containing runs of zeroes.
const mask = [0xa5, 0x71, 0x3c, 0x96, 0x59, 0xca, 0x87, 0x2d];
export function driftPhases(id) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error("Invalid Orbit ID");
  const bytes = Uint8Array.from(id.match(/../g), v => parseInt(v, 16));
  const group = crc(bytes) & GROUP_MASK;
  const words = Array.from({ length: 4 }, (_, i) => bytes.slice(4 * i, 4 * i + 4));
  return [...words, parity(words, false), parity(words, true)].map((word, phase) => {
    const packet = [...word, (phase << 5) | (group >> 6), (group & 63) << 2];
    const check = crc(packet) & CHECK_MASK;
    packet[5] |= check >>> 16;
    packet.push(check >> 8, check);
    return Array.from({ length: 64 }, (_, j) => {
      const k = (j * 29) & 63, i = k >> 3;
      return ((packet[i] ^ mask[i]) >> (k & 7)) & 1;
    });
  });
}

function syndrome(bytes) {
  const check = ((bytes[5] & 3) << 16) | (bytes[6] << 8) | bytes[7];
  return (crc([bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5] & 252]) & CHECK_MASK) ^ check;
}

// A bad patch changes the CRC by a fixed amount. Look it up once per
// candidate instead of rechecking all 64 possible repairs on the phone.
const repairs = new Map();
const empty = syndrome(new Uint8Array(8));
for (let k = 0; k < 64; k++) {
  const error = new Uint8Array(8);
  error[k >> 3] = 1 << (k & 7);
  repairs.set(syndrome(error) ^ empty, k);
}

export function parseDrift(bits, knownGroup) {
  if (bits.length !== 64) return null;
  for (const inverted of [0, 1]) {
    const bytes = Uint8Array.from(mask);
    for (let j = 0; j < 64; j++) {
      const k = (j * 29) & 63;
      bytes[k >> 3] ^= (bits[j] ^ inverted) << (k & 7);
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) {
        if (knownGroup == null || knownGroup > GROUP_MASK) break;
        bytes[4] = (bytes[4] & 224) | (knownGroup >> 6);
        bytes[5] = ((knownGroup & 63) << 2) | (bytes[5] & 3);
      }
      const error = syndrome(bytes);
      if (error) {
        const k = repairs.get(error);
        if (k == null) continue;
        bytes[k >> 3] ^= 1 << (k & 7);
      }
      const phase = bytes[4] >> 5;
      if (phase >= 6) break;
      const group = ((bytes[4] & 31) << 6) | (bytes[5] >> 2);
      return { total: 4, phase, group, part: bytes.slice(0, 4), drift: true, mesh: true };
    }
  }
  return null;
}

// Subtract the known words from the parity equations, then solve for
// at most two missing words. Validate the reconstructed ID before use.
export function recoverDrift(parts, group) {
  if (parts.size !== 4) return null;
  const words = Array.from({ length: 4 }, (_, i) => parts.get(i)?.part ?? new Uint8Array(4));
  const missing = [0, 1, 2, 3].filter(i => !parts.has(i));
  if (missing.length > 2) return null;
  if (missing.length) {
    const [a, b] = missing;
    const p = parity(words, false), q = parity(words, true);
    const factor = b != null ? (1 << a) ^ (1 << b) : parts.has(4) ? 1 : 1 << a;
    let inverse = 1;
    while (multiply(inverse, factor) !== 1) inverse++;
    for (let i = 0; i < 4; i++) {
      const sum = p[i] ^ parts.get(4)?.part[i];
      const weighted = q[i] ^ parts.get(5)?.part[i];
      const rhs = b != null ? weighted ^ multiply(1 << b, sum) : parts.has(4) ? sum : weighted;
      words[a][i] = multiply(inverse, rhs);
      if (b != null) words[b][i] = sum ^ words[a][i];
    }
  }
  const bytes = new Uint8Array(16);
  words.forEach((word, i) => bytes.set(word, 4 * i));
  if ((crc(bytes) & GROUP_MASK) !== group) return null;
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}
