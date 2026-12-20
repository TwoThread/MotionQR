// Shared by the renderer and the reader, so both agree on where the code
// sits: the centre of the sphere's outline (not of its brightness, which
// folds and highlights pull around) and its radius in every direction.

export const BINS = 140; // divisible by the 14 sectors
const TAU = 2 * Math.PI;

export const binOf = (dx, dy) => Math.floor((Math.atan2(dy, dx) / TAU + 1) * BINS) % BINS;

/** Outline radius per angular bin around (cx, cy), lightly smoothed. */
export function outline(xs, ys, count, cx, cy) {
  // Farthest point per bin (the inputs are already cleaned of stray points:
  // visible dots for the renderer, one connected island for the reader).
  const raw = new Float32Array(BINS);
  for (let i = 0; i < count; i++) {
    const dx = xs[i] - cx, dy = ys[i] - cy;
    const b = binOf(dx, dy);
    const d = dx * dx + dy * dy;
    if (d > raw[b]) raw[b] = d;
  }
  for (let b = 0; b < BINS; b++) raw[b] = Math.sqrt(raw[b]);
  const sil = new Float32Array(BINS);
  for (let b = 0; b < BINS; b++) sil[b] = (raw[(b + BINS - 1) % BINS] + 2 * raw[b] + raw[(b + 1) % BINS]) / 4;
  return sil;
}

/** Centre and outline of a point cloud: iterate centre = area centroid of the outline. */
export function shape(xs, ys, count) {
  let cx = 0, cy = 0;
  for (let i = 0; i < count; i++) {
    cx += xs[i];
    cy += ys[i];
  }
  cx /= count;
  cy /= count;
  let sil = null;
  for (let it = 0; it < 4; it++) {
    sil = outline(xs, ys, count, cx, cy);
    // Centroid of the star-shaped polygon (area-weighted triangle fan).
    let A = 0, mx = 0, my = 0;
    for (let b = 0; b < BINS; b++) {
      const a0 = ((b + 0.5) / BINS) * TAU, a1 = ((b + 1.5) / BINS) * TAU;
      const r0 = sil[b], r1 = sil[(b + 1) % BINS];
      const x0 = r0 * Math.cos(a0), y0 = r0 * Math.sin(a0), x1 = r1 * Math.cos(a1), y1 = r1 * Math.sin(a1);
      const cross = x0 * y1 - x1 * y0;
      A += cross;
      mx += (x0 + x1) * cross;
      my += (y0 + y1) * cross;
    }
    if (Math.abs(A) < 1e-6) break;
    const dx = mx / (3 * A), dy = my / (3 * A);
    cx += dx;
    cy += dy;
    if (Math.hypot(dx, dy) < 0.25) break;
  }
  sil = outline(xs, ys, count, cx, cy);
  return { cx, cy, sil };
}
