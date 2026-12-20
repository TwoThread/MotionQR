import { travel } from "./travel.js";
import { FIELD_SIZE, FIELD_RADIUS, siteIndex, sampleField } from "./mesh-format.js";

// A latitude/longitude particle surface. Displace the sphere in 3D before
// projection so that folds pass in front of one another as the field turns.
const { sin, cos, PI } = Math;
const columns = Array.from({ length: 180 }, (_, i) => i * PI / 90);
const rows = Array.from({ length: 113 }, (_, i) => {
  const v = (i - 56) * PI / 114;
  return { v, y: sin(v), radius: cos(v) };
});

// Draw additive, subpixel particles into a single reusable buffer. This
// avoids tens of thousands of canvas state changes for every frame.
const buffers = new WeakMap();
export function drawMesh(g, design, time, signal) {
  const drift = design.shape === "Drift";
  const { previous, current, fade } = signal;
  // Slow the central surface so the small data shifts remain measurable.
  // The outer folds and lighting have their own continuous time scale.
  const t = drift ? time * 0.014 : time;
  const n = g.canvas.width;
  const scale = n / FIELD_SIZE;
  let buffer = buffers.get(g);
  if (!buffer || buffer.image.width !== n) {
    buffer = { image: g.createImageData(n, n), offsets: new Float32Array(64) };
    buffers.set(g, buffer);
  }
  if (drift) travel(signal.frames, signal.seconds, buffer.offsets);
  const data = buffer.image.data;
  new Uint32Array(data.buffer).fill(0xff000000);
  const orbit = design.motion === "Orbit";
  const waveSpeed = design.motion === "Wave" ? 1.55 : 1;
  const pulse = design.motion === "Bloom" ? 0.055 * sin(2.4 * t) : 0;
  const tilt = 0.38 * cos(t * 0.61), roll = -0.24 + 0.26 * sin(t * 0.48);
  const ct = cos(tilt), st = sin(tilt), cr = cos(roll), sr = sin(roll);
  const twist = (orbit ? 0.29 : 0.41) * sin(0.57 * t);

  for (const { v, y, radius } of rows) {
    const twistRow = twist * sin(3 * v - t * 0.5) + 0.22 * t;
    const fold = 0.09 * sin(6 * v + 1.3 * t);
    for (const u of columns) {
      const a = u + twistRow;
      const wave = sin(4 * u + 3 * v - 1.25 * t * waveSpeed);
      const crest = cos(3 * u - 5 * v + 0.88 * t);
      const r = 352 * (1 + pulse + fold + radius * (0.16 * wave + 0.095 * crest));
      const x = radius * sin(a), z = radius * cos(a);
      const up = y * ct - z * st, depth = y * st + z * ct;
      const zoom = r / (1 - 0.00047 * depth * r);
      let px = (x * cr - up * sr) * zoom;
      let py = (up * cr + x * sr) * zoom;
      const radial = Math.sqrt(px * px + py * py);
      const light = 0.5 + 0.5 * sin(2 * u + 6 * v + 1.6 * wave - (drift ? 0.56 : 1.65) * time);
      const strength = (0.23 + 0.77 * light ** 2) * (0.6 + 0.4 * depth);
      let tone = drift ? 0.35 : 0.085;
      if (drift) {
        if (radial < FIELD_RADIUS) {
          const envelope = Math.min(1, (FIELD_RADIUS - radial) / 20);
          px += envelope * sampleField(px / FIELD_RADIUS, py / FIELD_RADIUS, buffer.offsets);
        } else {
          const edge = Math.min(1, (radial - FIELD_RADIUS) / 142);
          const weight = edge * edge * (3 - 2 * edge);
          const swell = 0.062 * sin(3 * u + 4 * v + time * 0.58 * waveSpeed)
            + (design.motion === "Bloom" ? 0.04 * sin(time * 0.8) : 0);
          const turn = (orbit ? 0.09 : 0.055) * sin(2 * v + time * 0.45);
          const x0 = px;
          px += weight * (px * swell - py * turn);
          py += weight * (py * swell + x0 * turn);
        }
      } else if (radial < FIELD_RADIUS) {
        const index = siteIndex(px / FIELD_RADIUS, py / FIELD_RADIUS);
        const value = previous[index] * (1 - fade) + current[index] * fade;
        tone = 0.34 + 0.39 * value;
      }
      const greenRatio = drift ? 0.15 + 0.79 * light ** 2 : 0.075 + 0.87 * light ** 2;
      const blue = 255 * (drift ? 0.34 + 0.63 * strength : 0.23 + 0.74 * strength);
      const green = blue * greenRatio;
      const red = blue * Math.max(0, tone - 0.22 * greenRatio);
      const cx = px * scale + n / 2, cy = py * scale + n / 2;
      const size = (1.33 + 1.05 * strength + 0.27 * depth) * scale * (0.68 + 0.32 * radius);
      const radius2 = (size + 0.6) ** 2;
      const extent = Math.ceil(size + 0.6);
      if (cx < extent || cy < extent || cx >= n - extent || cy >= n - extent) continue;
      for (let j = Math.floor(cy) - extent; j <= cy + extent; j++) {
        const dy2 = (j - cy) ** 2;
        for (let i = Math.floor(cx) - extent; i <= cx + extent; i++) {
          const d2 = (i - cx) ** 2 + dy2;
          if (d2 >= radius2) continue;
          const alpha = Math.min(1, 1.5 * (1 - d2 / radius2));
          const p = 4 * (j * n + i);
          const weight = Math.min(alpha, (255 - data[p + 2]) / blue);
          data[p] += weight * red;
          data[p + 1] += weight * green;
          data[p + 2] += weight * blue;
        }
      }
    }
  }
  g.putImageData(buffer.image, 0, 0);
}
