// Nova: an animated code built like Spotify Codes and App Clip Codes: the
// data is static geometry that one camera frame can read, and the motion is
// decoration. This module holds the layout and the bit coding, and has no
// DOM or canvas dependencies.
//
// Around a gently moving dot sphere (decoration only) sit:
//   - a continuous finder ring with one notch: the reader fits an ellipse to
//     it (position, size, tilt) and the notch gives the rotation;
//   - 3 data rings of 32 arcs each. An arc that is lit is a 1, a gap is a 0.
//     Bits are read from brightness, never from colour, so the colours are
//     free to flow and a camera's white balance or exposure cannot flip them.
// 96 bits = a 6-byte token + 6 Reed-Solomon bytes (fixes 3 bad bytes),
// XORed with a fixed pseudo-random sequence so no ring is all gaps.
//
// Radii are fractions of the finder ring's centre line.

export const SEGMENTS = 32;
export const DATA_RINGS = 3;
export const FINDER_W = 0.05; // finder ring thickness
export const DATA_R = [0.85, 0.72, 0.59]; // data ring centre lines, outer first
export const DATA_W = 0.075; // data ring thickness
export const ARC_FILL = 0.8; // share of a segment an arc covers
export const NOTCH = (9 * Math.PI) / 180; // notch width in the finder ring
export const NOTCH_AT = 0; // the notch is centred on angle 0; segment 0 starts there
// The whole code turns at this rate (rad/s, clockwise on screen). It is
// decoration, and also the liveness check: the reader only accepts a code
// it has watched turn at this rate, so a photo or screenshot is refused.
export const SPIN = 0.35;
export const BLOB_R = 0.44; // the decorative sphere stays inside this radius
export const TOKEN_BYTES = 6;
export const PARITY = 6;
export const BITS = SEGMENTS * DATA_RINGS; // 96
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

/** Token -> BITS bits; bit k sits in data ring floor(k / SEGMENTS), segment k % SEGMENTS. */
export function encodeBits(token) {
  const block = rsEncode(tokenToBytes(token));
  const bits = new Uint8Array(BITS);
  for (let k = 0; k < BITS; k++) bits[k] = ((block[k >> 3] >> (7 - (k & 7))) & 1) ^ WHITEN[k];
  return bits;
}

/** BITS hard bits -> token string, or null when they cannot be corrected. */
export function decodeBits(bits) {
  const block = new Uint8Array(BITS / 8);
  for (let k = 0; k < BITS; k++) if (bits[k] ^ WHITEN[k]) block[k >> 3] |= 1 << (7 - (k & 7));
  const data = rsDecode(block);
  return data ? bytesToToken(data) : null;
}

/** Angle (radians, from the notch, in the code's own frame) of a segment's centre. */
export const segmentAngle = (j) => NOTCH_AT + ((j + 0.5) * 2 * Math.PI) / SEGMENTS;
