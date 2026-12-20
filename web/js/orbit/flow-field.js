// A spiral distributes equal-sized motion samples across the projected
// surface. Neighbours follow different tangents of the same curved field.
export const RADIUS = 0.403;
export const FLOW = Array.from({ length: 64 }, (_, i) => {
  const angle = i * Math.PI * (3 - Math.sqrt(5));
  const r = 0.816 * Math.sqrt((i + 0.5) / 64);
  const x = r * Math.cos(angle), y = r * Math.sin(angle);
  const arc = 1.7 * x + 1.1 * y + 0.4 * Math.sin(4 * y);
  return { x, y, dx: Math.cos(arc), dy: Math.sin(arc) };
});

export function contour(a) {
  return 1 + 0.083 * Math.cos(3 * a + 0.5) + 0.058 * Math.sin(5 * a - 0.7) + 0.025 * Math.cos(7 * a);
}
