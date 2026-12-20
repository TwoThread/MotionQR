import { FIELD_SIZE, FIELD_RADIUS, siteIndex } from "./mesh-format.js";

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
export function drawMesh(g, design, time, previous, current, fade, phaseTime) {
  const drift = design.shape === "Drift";
  // Separate surface motion from the optical clock. Keep the particles
  // together during a phase while the light travels over the folds.
  const t = drift ? time * 0.045 : time;
  const n = g.canvas.width;
  const scale = n / FIELD_SIZE;
  let buffer = buffers.get(g);
  if (!buffer || buffer.width !== n) {
    buffer = g.createImageData(n, n);
    buffers.set(g, buffer);
  }
  const data = buffer.data;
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
      const py = (up * cr + x * sr) * zoom;
      const radial = Math.sqrt(px * px + py * py);
      const light = 0.5 + 0.5 * sin(2 * u + 6 * v + 1.6 * wave - 1.65 * time);
      const strength = (0.23 + 0.77 * light ** 2) * (0.6 + 0.4 * depth);
      // Drift changes position only. Mesh encodes the signal in the
      // red/blue balance instead. Neither draws a separate overlay.
      let tone = drift ? 0.35 : 0.085;
      if (drift && radial < FIELD_RADIUS) {
        const index = siteIndex(px / FIELD_RADIUS, py / FIELD_RADIUS);
        px += (current[index] ? 1 : -1) * (phaseTime - 0.5) * 8;
      } else if (!drift && radial < FIELD_RADIUS) {
        const index = siteIndex(px / FIELD_RADIUS, py / FIELD_RADIUS);
        const value = previous[index] * (1 - fade) + current[index] * fade;
        tone = 0.34 + 0.39 * value;
      }
      const greenRatio = 0.075 + 0.87 * light ** 2;
      const blue = 255 * (0.23 + 0.74 * strength);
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
  g.putImageData(buffer, 0, 0);
}
