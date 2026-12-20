// Orbit v3. Coordinates are centred on an 800-unit square. Every phase has
// four rings of 32 samples, clockwise from 12 o'clock, MSB first.
export const RIM = 364;
export const INNER = 160;
export const RIM_WIDTH = 10;
export const LANE_RADII = [193, 237, 281, 325];
export const COUNT = 8;
export const PHASE_MS = 100;
export const CELLS = Array.from({ length: 128 }, (_, i) => {
  const ring = i >> 5;
  const angle = (i % 32 + (ring % 2) / 2) * Math.PI / 16;
  const r = LANE_RADII[ring];
  return { x: r * Math.sin(angle), y: -r * Math.cos(angle), angle, ring };
});

export function newId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
}

// CRCs reject misread cells and mixed frames. They do not authenticate a user.
export function crc(bytes) {
  let c = -1;
  for (const b of bytes) {
    c ^= b;
    for (let j = 0; j < 8; j++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return ~c >>> 0;
}

// Each lane has a unique run of five lights followed by three gaps.
// The six remaining quartets each light two positions, so a run of five
// cannot occur in the data. Every pattern has exactly 17 lights per lane.
const DIGITS = [3, 0, 4, 1, 5, 2];
const SYMBOLS = [0b1100, 0b1010, 0b1001, 0b0101, 0b0011, 0b0110];

function encodeLane(value) {
  const bits = [1, 1, 1, 1, 1, 0, 0, 0];
  // Six base-six digits hold 15 bits. Interleave high and low digits
  // to spread the changing symbols around the circle.
  for (const digit of DIGITS) {
    const symbol = SYMBOLS[Math.floor(value / 6 ** digit) % 6];
    for (let i = 3; i >= 0; i--) bits.push((symbol >> i) & 1);
  }
  return bits;
}

export function phases(id) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error("Invalid Orbit ID");
  const bytes = Uint8Array.from(id.match(/../g), v => parseInt(v, 16));
  const group = crc(bytes);
  return Array.from({ length: COUNT }, (_, phase) => {
    const pair = (bytes[phase * 2] << 8) | bytes[phase * 2 + 1];
    return LANE_RADII.flatMap((_, ring) => {
      const checkByte = (group >>> (24 - 8 * ring)) & 255;
      const nibble = (pair >>> (12 - 4 * ring)) & 15;
      return encodeLane((checkByte << 7) | (phase << 4) | nibble);
    });
  });
}

export function decodeLane(bits) {
  if (bits.length !== 32) return null;
  let marker = 0;
  for (let i = 0; i < 39; i++) {
    marker = ((marker << 1) | bits[i & 31]) & 255;
    if (marker !== 0xf8) continue;
    let value = 0;
    for (const digit of DIGITS) {
      let symbol = 0;
      for (let j = 0; j < 4; j++) symbol = (symbol << 1) | bits[++i & 31];
      const index = SYMBOLS.indexOf(symbol);
      if (index < 0) return null;
      value += index * 6 ** digit;
    }
    return value < 32768 ? value : null;
  }
  return null;
}

export function combineLanes(lanes) {
  if (lanes.length !== 4 || lanes.some(v => v === null)) return null;
  const phase = (lanes[0] >> 4) & 7;
  if (lanes.some(v => ((v >> 4) & 7) !== phase)) return null;
  const group = lanes.reduce((sum, value) => sum * 256 + (value >> 7), 0);
  const pair = lanes.reduce((sum, value) => sum * 16 + (value & 15), 0);
  return { total: COUNT, phase, group, part: [pair >> 8, pair & 255] };
}

export function parsePhase(bits) {
  if (bits.length !== 128) return null;
  return combineLanes(LANE_RADII.map((_, i) => decodeLane(bits.slice(32 * i, 32 * i + 32))));
}

export class Reader {
  parts = new Map();

  push(frame, now) {
    if (!frame) return null;
    const { group, phase, total, part } = frame;
    if (group !== this.group || total !== this.total || frame.mesh !== this.mesh || frame.drift !== this.drift) this.parts.clear();
    this.drift = frame.drift;
    this.mesh = frame.mesh;
    this.group = group;
    this.total = total;
    for (const [index, entry] of this.parts) {
      if (now - entry.now > 4000) this.parts.delete(index);
    }
    this.parts.set(phase, { part, now });
    if (this.parts.size !== total) return null;

    const bytes = new Uint8Array(16);
    for (const [index, entry] of this.parts) bytes.set(entry.part, index * (16 / total));
    this.parts.clear();
    const checksum = crc(bytes);
    if ((total === 2 || this.mesh ? checksum & 0xffffff : checksum) !== group) return null;
    return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  }
}
