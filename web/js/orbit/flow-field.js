import { projectMesh } from "./mesh.js";

// A spiral distributes equal-sized motion samples across the projected
// surface. Neighbours follow different tangents of the same curved field.
export const MESH_RADIUS = 372;
export const FLOW = Array.from({ length: 64 }, (_, i) => {
  const angle = i * Math.PI * (3 - Math.sqrt(5));
  const r = 0.816 * Math.sqrt((i + 0.5) / 64);
  const x = r * Math.cos(angle), y = r * Math.sin(angle);
  const arc = 1.7 * x + 1.1 * y + 0.4 * Math.sin(4 * y);
  return { x, y, dx: Math.cos(arc), dy: Math.sin(arc) };
});

// Silhouette used in earlier full-surface Drift exports.
export function contour(a) {
  return 1 + 0.083 * Math.cos(3 * a + 0.5) + 0.058 * Math.sin(5 * a - 0.7) + 0.025 * Math.cos(7 * a);
}

// Use the folds themselves for alignment. Smooth a polar envelope of
// the projected dots instead of drawing any targets on the artwork.
const bins = 128;
const binScale = bins / (2 * Math.PI);
let silhouette;
export function meshContour(a) {
  if (!silhouette) {
    const radii = new Float32Array(bins);
    projectMesh("Orbit", 0, (x, y) => {
      const i = Math.round(Math.atan2(y, x) * binScale) & (bins - 1);
      radii[i] = Math.max(radii[i], Math.hypot(x, y) / MESH_RADIUS);
    });
    silhouette = radii.map((r, i) => (2 * r + radii[(i + 1) % bins] + radii[(i + bins - 1) % bins]) / 4);
  }
  const f = a * binScale + bins * 2;
  const i = Math.floor(f);
  return silhouette[i % bins] * (1 - (f - i)) + silhouette[(i + 1) % bins] * (f - i);
}
