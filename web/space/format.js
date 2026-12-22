// The Space code: a 64-bit ID in four patterns of 64 bits each, any two of
// which are enough to rebuild it. Orbit's Drift and Cloud need four of six
// patterns, so a Space scan is over in about half the pattern time.
//
// One pattern = 32 data bits, 2 bits saying which pattern it is, 11 bits
// shared by all patterns of the same ID (the group) and a 19-bit checksum.

export const ID_HEX = 16; // hex digits in an ID
export const PATTERNS = 4;
export const MIN_PATTERNS = 2; // enough to rebuild the ID
export const PATTERNS_PER_SECOND = 8;
export const SLOT_MS = 1000 / PATTERNS_PER_SECOND;
export const CELLS = 64;
const CHECK_MASK = 0x7ffff;

export const validId = id => typeof id === "string" && /^[a-f0-9]{16}$/.test(id);

export function newId() {
  return toHex(crypto.getRandomValues(new Uint8Array(ID_HEX / 2)));
}

const toHex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");

const CRC = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let j = 0; j < 8; j++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0);
  return i;
});
// Checksums reject misread and mixed patterns. They do not authenticate.
function crc(bytes, count = bytes.length) {
  let c = -1;
  for (let i = 0; i < count; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}

// Multiplication by 2 in GF(256), polynomial x^8+x^4+x^3+x^2+1.
const twice = a => (a << 1) ^ (a & 128 ? 0x11d : 0);
const HALF = new Uint8Array(256);
const THIRD = new Uint8Array(256);
for (let a = 0; a < 256; a++) {
  HALF[twice(a)] = a;
  THIRD[twice(a) ^ a] = a;
}

// Bit j of a pattern sits at packet bit k = 29 j mod 64, so neighbouring
// dots carry unrelated bits. The mask keeps an ID of zeroes from turning
// into one coherent motion.
const MASK = [0xa5, 0x71, 0x3c, 0x96, 0x59, 0xca, 0x87, 0x2d];
const ORDER = Uint8Array.from({ length: CELLS }, (_, j) => (j * 29) & 63);

const groupOf = bytes => crc(bytes) >>> 21;

/** The four 64-bit patterns of an ID: words a, b, a+b and a+2b. */
export function patterns(id) {
  if (!validId(id)) throw new Error("Invalid Space ID");
  const bytes = Uint8Array.from(id.match(/../g), v => parseInt(v, 16));
  const group = groupOf(bytes);
  const a = bytes.slice(0, 4), b = bytes.slice(4);
  return [a, b, a.map((v, i) => v ^ b[i]), a.map((v, i) => v ^ twice(b[i]))].map((word, index) => {
    const packet = Uint8Array.of(...word, (index << 6) | (group >> 5), (group & 31) << 3, 0, 0);
    const check = crc(packet, 6) & CHECK_MASK;
    packet[5] |= check >>> 16;
    packet[6] = check >>> 8;
    packet[7] = check;
    return Array.from(ORDER, k => ((packet[k >> 3] ^ MASK[k >> 3]) >> (k & 7)) & 1);
  });
}

function syndrome(packet) {
  const check = ((packet[5] & 7) << 16) | (packet[6] << 8) | packet[7];
  const low = packet[5];
  packet[5] &= 248;
  const sum = crc(packet, 6) & CHECK_MASK;
  packet[5] = low;
  return sum ^ check;
}

// One wrong bit changes the checksum by a fixed amount: look it up.
const REPAIR = new Map();
{
  const empty = syndrome(new Uint8Array(8));
  for (let k = 0; k < CELLS; k++) {
    const error = new Uint8Array(8);
    error[k >> 3] = 1 << (k & 7);
    REPAIR.set(syndrome(error) ^ empty, k);
  }
}

const work = new Uint8Array(8);
/**
 * Check 64 bits (either polarity) and correct at most one of them. Returns
 * {index, inverted, group, part}, or null.
 */
export function parsePattern(bits) {
  for (let inverted = 0; inverted < 2; inverted++) {
    work.set(MASK);
    for (let j = 0; j < CELLS; j++) work[ORDER[j] >> 3] ^= (bits[j] ^ inverted) << (ORDER[j] & 7);
    const error = syndrome(work);
    if (error) {
      const k = REPAIR.get(error);
      if (k === undefined) continue;
      work[k >> 3] ^= 1 << (k & 7);
    }
    return { index: work[4] >> 6, inverted, group: ((work[4] & 63) << 5) | (work[5] >> 3), part: work.slice(0, 4) };
  }
  return null;
}

/** Rebuild the ID from two different patterns; null when they do not belong together. */
export function recover(first, second) {
  if (first.group !== second.group || first.index === second.index) return null;
  const [x, y] = first.index < second.index ? [first, second] : [second, first];
  const bytes = new Uint8Array(8);
  for (let i = 0; i < 4; i++) {
    const p = x.part[i], q = y.part[i];
    let a = p, b = q;
    if (x.index === 0) b = y.index === 1 ? q : y.index === 2 ? p ^ q : HALF[p ^ q];
    else if (x.index === 1) a = y.index === 2 ? p ^ q : q ^ twice(p);
    if (x.index === 1) b = p;
    if (x.index === 2) {
      b = THIRD[p ^ q];
      a = p ^ b;
    }
    bytes[i] = a;
    bytes[i + 4] = b;
  }
  return groupOf(bytes) === first.group ? toHex(bytes) : null;
}
