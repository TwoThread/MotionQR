// Nova: a slowly turning cloud of particles that carries a single-use token,
// in the spirit of the Apple Watch pairing cloud. This module holds the
// layout and the bit coding, and has no DOM or canvas dependencies.
//
// The data is in how densely the particles gather in each region of the
// cloud. The disc is split into 3 rings of 16, 32 and 48 cells (cells of
// about the same size); a dense cell is a 1 and a sparse cell is a 0. The
// cells are not drawn: they only shape the probability of where a particle
// is born, so the cloud looks like soft clumps. The bits are read from how
// much "ink" a region has, which survives blur, distance and exposure.
//
// The whole cloud turns slowly. That is part of the look, and it is the
// liveness check: the reader only accepts a code it has watched turn at
// this rate, so a photo or a screenshot of the cloud is refused.
//
// 96 bits = a 6-byte token + 6 Reed-Solomon bytes (fixes 3 bad bytes),
// XORed with a fixed pseudo-random sequence so dense and sparse cells mix.
// Lengths are in units of the cloud radius.

export const RINGS = [
  { r0: 0.16, r1: 0.42, cells: 16 },
  { r0: 0.42, r1: 0.66, cells: 32 },
  { r0: 0.66, r1: 0.88, cells: 48 },
];
export const RIM = [0.88, 0.97]; // even band around the data
export const FEATHER = 1.1; // the cloud fades out by this radius
export const DENSE = 1.0; // relative particle density of a 1 cell
export const SPARSE = 0.32; // ... of a 0 cell
export const CORE = 0.95; // ... inside the inner ring
export const RIM_LEVEL = 0.95; // ... of the rim
// The cloud turns at this rate (rad/s, clockwise on screen).
export const SPIN = 0.3;
export const BINS = 384; // angular resolution of the reader (cells are 24, 12 and 8 bins)
export const SYMMETRY = 16; // the cell grid repeats every 2*PI/16
export const TOKEN_BYTES = 6;
export const PARITY = 6;
export const BITS = RINGS.reduce((n, r) => n + r.cells, 0); // 96
export const PREFIX = "MQ:";

// ---------------------------------------------------------------- GF(256)
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
const div = (a, b) => (a ? EXP[(LOG[a] + 255 - LOG[b]) % 255] : 0);

// Generator polynomial with roots a^0 .. a^(PARITY-1), highest degree first.
const GEN = (() => {
  let g = [1];
  for (let i = 0; i < PARITY; i++) {
    const next = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) {
      next[j] ^= g[j];
      next[j + 1] ^= mul(g[j], EXP[i]);
    }
    g = next;
  }
  return g;
})();

/** Append PARITY Reed-Solomon bytes to `data`. */
export function rsEncode(data) {
  const out = new Uint8Array(data.length + PARITY);
  out.set(data);
  const rem = new Uint8Array(PARITY);
  for (const d of data) {
    const f = d ^ rem[0];
    rem.copyWithin(0, 1);
    rem[PARITY - 1] = 0;
    for (let j = 0; j < PARITY; j++) rem[j] ^= mul(GEN[j + 1], f);
  }
  out.set(rem, data.length);
  return out;
}

/**
 * Correct up to PARITY/2 byte errors in place. Returns the data bytes, or
 * null when the block cannot be corrected.
 */
export function rsDecode(block) {
  const n = block.length;
  const msg = Uint8Array.from(block);
  // Syndromes S_i = msg(a^i); the highest-degree coefficient is msg[0].
  const S = new Array(PARITY).fill(0);
  let clean = true;
  for (let i = 0; i < PARITY; i++) {
    let s = 0;
    for (let j = 0; j < n; j++) s = mul(s, EXP[i]) ^ msg[j];
    S[i] = s;
    if (s) clean = false;
  }
  if (clean) return msg.slice(0, n - PARITY);

  // Berlekamp-Massey: error locator sigma, lowest degree first.
  let C = [1];
  let B = [1];
  let L = 0;
  let m = 1;
  let b = 1;
  for (let k = 0; k < PARITY; k++) {
    let d = S[k];
    for (let i = 1; i <= L; i++) d ^= mul(C[i] || 0, S[k - i]);
    if (d === 0) {
      m++;
      continue;
    }
    const T = C.slice();
    const coef = div(d, b);
    const need = B.length + m;
    while (C.length < need) C.push(0);
    for (let i = 0; i < B.length; i++) C[i + m] ^= mul(coef, B[i]);
    if (2 * L <= k) {
      L = k + 1 - L;
      B = T;
      b = d;
      m = 1;
    } else m++;
  }
  while (C.length > 1 && C[C.length - 1] === 0) C.pop();
  if (L > PARITY / 2 || C.length - 1 !== L) return null;

  // Chien search. Position j (index from the start) has locator a^(n-1-j).
  const positions = [];
  for (let j = 0; j < n; j++) {
    const xinv = EXP[(255 - (n - 1 - j)) % 255];
    let v = 0;
    for (let i = C.length - 1; i >= 0; i--) v = mul(v, xinv) ^ C[i];
    if (v === 0) positions.push(j);
  }
  if (positions.length !== L) return null;

  // Forney. Omega = S(x) * C(x) mod x^PARITY (lowest degree first).
  const omega = new Array(PARITY).fill(0);
  for (let i = 0; i < PARITY; i++) for (let j = 0; j <= i && j < C.length; j++) omega[i] ^= mul(C[j], S[i - j]);
  for (const j of positions) {
    const X = EXP[(n - 1 - j) % 255];
    const xinv = EXP[(255 - (n - 1 - j)) % 255];
    let num = 0;
    for (let i = PARITY - 1; i >= 0; i--) num = mul(num, xinv) ^ omega[i];
    let den = 0; // C'(x^-1): only odd terms survive in characteristic 2
    for (let i = 1; i < C.length; i += 2) den ^= mul(C[i], EXP[(LOG[xinv] * (i - 1)) % 255]);
    if (!den) return null;
    msg[j] ^= mul(X, div(num, den));
  }
  // Verify.
  for (let i = 0; i < PARITY; i++) {
    let s = 0;
    for (let j = 0; j < n; j++) s = mul(s, EXP[i]) ^ msg[j];
    if (s) return null;
  }
  return msg.slice(0, n - PARITY);
}

// ---------------------------------------------------------------- bits
const WHITEN = (() => {
  const out = new Uint8Array(BITS);
  let s = 0x5a;
  for (let i = 0; i < out.length; i++) {
    const bit = ((s >> 6) ^ (s >> 5)) & 1; // x^7 + x^6 + 1
    s = ((s << 1) | bit) & 0x7f;
    out[i] = bit;
  }
  return out;
})();

export function tokenToBytes(token) {
  const b64 = token.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64);
  if (bin.length !== TOKEN_BYTES) throw new Error(`token must be ${TOKEN_BYTES} bytes`);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function bytesToToken(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Token -> BITS bits, ring by ring from the inside out, cell 0 first. */
export function encodeBits(token) {
  const block = rsEncode(tokenToBytes(token));
  const bits = new Uint8Array(BITS);
  for (let k = 0; k < BITS; k++) bits[k] = ((block[k >> 3] >> (7 - (k & 7))) & 1) ^ WHITEN[k];
  return bits;
}

/**
 * BITS hard bits -> {token, errors} (errors = bytes that were corrected), or
 * null when they cannot be corrected.
 */
export function decodeBits(bits) {
  const block = new Uint8Array(BITS / 8);
  for (let k = 0; k < BITS; k++) if (bits[k] ^ WHITEN[k]) block[k >> 3] |= 1 << (7 - (k & 7));
  const data = rsDecode(block);
  if (!data) return null;
  const clean = rsEncode(data);
  let errors = 0;
  for (let i = 0; i < block.length; i++) if (clean[i] !== block[i]) errors++;
  return { token: bytesToToken(data), errors };
}

/** Density level (0..1) of the cloud at radius r, angle a (code frame), before smoothing. */
export function densityAt(bits, r, a) {
  if (r < RINGS[0].r0) return CORE;
  let base = 0;
  for (const ring of RINGS) {
    if (r < ring.r1) {
      const turn = (((a / (2 * Math.PI)) % 1) + 1) % 1;
      return bits[base + Math.floor(turn * ring.cells)] ? DENSE : SPARSE;
    }
    base += ring.cells;
  }
  if (r < RIM[1]) return RIM_LEVEL;
  if (r < FEATHER) {
    const u = (r - RIM[1]) / (FEATHER - RIM[1]);
    return RIM_LEVEL * 0.5 * (1 + Math.cos(Math.PI * u));
  }
  return 0;
}
