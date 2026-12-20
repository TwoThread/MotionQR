// Orbit v1. Coordinates are centred on an 800-unit square. Every phase has
// four rings of 32 samples, clockwise from 12 o'clock, MSB first.
export const ANCHOR = 315;
export const CELLS = Array.from({ length: 128 }, (_, i) => {
  const ring = i >> 5;
  const angle = (i % 32 + (ring % 2) / 2) * Math.PI / 16;
  const r = 193 + 44 * ring;
  return { x: r * Math.sin(angle), y: -r * Math.cos(angle), angle, ring };
});

export function newId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
}

// CRCs reject misread cells and mixed frames. They do not authenticate a user.
function crc(bytes) {
  let c = -1;
  for (const b of bytes) {
    c ^= b;
    for (let j = 0; j < 8; j++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return ~c >>> 0;
}

export function phases(id) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error("Invalid Orbit ID");
  const bytes = Uint8Array.from(id.match(/../g), v => parseInt(v, 16));
  const group = crc(bytes);
  return [0, 1].map(phase => {
    const frame = new Uint8Array(16);
    frame.set([0xd4 + phase, group >> 16, group >> 8, group]);
    frame.set(bytes.slice(phase * 8, phase * 8 + 8), 4);
    new DataView(frame.buffer).setUint32(12, crc(frame.subarray(0, 12)));
    return CELLS.map((_, i) => (frame[i >> 3] >> (7 - i % 8)) & 1);
  });
}

// Try the four possible choices of top-left anchor. Staggered lanes remain
// aligned after each quarter turn.
export function parsePhase(bits) {
  if (bits.length !== 128) return null;
  for (let turn = 0; turn < 4; turn++) {
    const buf = new Uint8Array(16);
    for (let i = 0; i < 128; i++) {
      const j = (i & ~31) + ((i + turn * 8) % 32);
      buf[i >> 3] |= bits[j] << (7 - i % 8);
    }
    if ((buf[0] & 254) !== 0xd4 || crc(buf.subarray(0, 12)) !== new DataView(buf.buffer).getUint32(12)) continue;
    return { phase: buf[0] & 1, group: (buf[1] << 16) | (buf[2] << 8) | buf[3], part: buf.slice(4, 12) };
  }
  return null;
}

export class Reader {
  last = null;

  push(frame, now) {
    if (!frame) return null;
    const prev = this.last;
    this.last = { ...frame, now };
    if (!prev || prev.phase === frame.phase || frame.group !== prev.group || now - prev.now > 4000) return null;
    const bytes = new Uint8Array(16);
    for (const f of [prev, frame]) bytes.set(f.part, f.phase * 8);
    if ((crc(bytes) & 0xffffff) !== frame.group) return null;
    this.last = null;
    return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  }
}
