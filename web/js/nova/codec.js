// Nova: an animated dot-sphere code. This module holds the frame layout and
// the bit coding, and has no DOM or canvas dependencies.
//
// The sphere is divided, in screen space around its centre, into 12 angular
// sectors and 2 rings (inner and outer, split at a fixed fraction of the
// outline radius in that direction). Each of the 24 cells shows cyan (bit 0)
// or violet (bit 1). The pattern turns freely, so one sector, the marker, is
// white and tells the reader where sector 0 is. Few, large cells keep the
// code readable from a distance.
//
//   sector 0        marker (white)
//   sectors 1-2     symbol index: 3 bits + 1 parity bit (one per cell)
//   sectors 3-11    18 data bits (9 sectors x 2 rings)
//
// An 8-byte short token plus 5 Reed-Solomon parity bytes (fixes 2 bad bytes)
// is 104 bits, padded to 108 and sent as 6 symbols that loop. Colours glide
// from one symbol to the next over most of each symbol, so the sphere never
// flickers. The bits are XORed with a fixed pseudo-random sequence so every
// symbol shows both colours.

export const SECTORS = 12;
export const RINGS = 2;
export const RING_SPLIT = 0.6; // inner ring is r < 0.6 x outline radius
export const INDEX_CELLS = 4; // sectors 1-2, both rings
export const DATA_FIRST = 3;
export const DATA_BITS = (SECTORS - DATA_FIRST) * RINGS; // 18 per symbol
export const TOKEN_BYTES = 8;
export const PARITY = 5;
export const SYMBOLS = Math.ceil(((TOKEN_BYTES + PARITY) * 8) / DATA_BITS); // 6
export const SYMBOL_MS = 450;
export const FADE = 0.45; // share of each symbol spent gliding from the last one
export const CYCLE_MS = SYMBOLS * SYMBOL_MS;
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
  const out = new Uint8Array(SYMBOLS * DATA_BITS);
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

/** Token string -> SYMBOLS arrays of DATA_BITS bits (0/1). */
export function encodeSymbols(token) {
  const block = rsEncode(tokenToBytes(token));
  const symbols = [];
  for (let s = 0; s < SYMBOLS; s++) {
    const bits = new Uint8Array(DATA_BITS);
    for (let i = 0; i < DATA_BITS; i++) {
      const k = s * DATA_BITS + i;
      const bit = k < block.length * 8 ? (block[k >> 3] >> (7 - (k & 7))) & 1 : 0;
      bits[i] = bit ^ WHITEN[k];
    }
    symbols.push(bits);
  }
  return symbols;
}

/** Hard bits (SYMBOLS x DATA_BITS, flattened) -> token string or null. */
export function decodeBits(flat) {
  const block = new Uint8Array(TOKEN_BYTES + PARITY);
  for (let k = 0; k < block.length * 8; k++) if (flat[k] ^ WHITEN[k]) block[k >> 3] |= 1 << (7 - (k & 7));
  const data = rsDecode(block);
  return data ? bytesToToken(data) : null;
}

/** The 4 index cells for a symbol: 3 bits, MSB first, then their parity. */
export function indexBits(symbolIndex) {
  const b = [(symbolIndex >> 2) & 1, (symbolIndex >> 1) & 1, symbolIndex & 1];
  return [...b, b[0] ^ b[1] ^ b[2]];
}

/** What a cell shows for a symbol: "marker", or a bit 0/1. */
export function cellValue(symbolIndex, bits, sector, ring) {
  if (sector === 0) return "marker";
  if (sector < DATA_FIRST) return indexBits(symbolIndex)[(sector - 1) * RINGS + ring];
  return bits[(sector - DATA_FIRST) * RINGS + ring];
}
