// Geometry of the folded particle surface, from Orbit.
export const FIELD_SIZE = 940;

// A latitude/longitude particle surface. Displace the sphere in 3D before
// projection so that folds pass in front of one another as the field turns.
const { sin, cos, PI } = Math;
const columns = Array.from({ length: 180 }, (_, i) => i * PI / 90);
const rows = Array.from({ length: 113 }, (_, i) => {
  const v = (i - 56) * PI / 114;
  return { v, y: sin(v), radius: cos(v) };
});

// Project the rest position of the folded sheet. The display and the
// camera reader share this geometry.
export function projectMesh(motion, t, visit) {
  const orbit = motion === "Orbit";
  const waveSpeed = motion === "Wave" ? 1.55 : 1;
  const pulse = motion === "Bloom" ? 0.055 * sin(2.4 * t) : 0;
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
      const px = (x * cr - up * sr) * zoom;
      const py = (up * cr + x * sr) * zoom;
      visit(px, py, depth, radius, u, v, wave);
    }
  }
}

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
  return interpolate(silhouette, a);
}

// Unevenly spaced folds let the scanner track the ball's orientation
// while traveling waves continually reshape its silhouette.
export const SPHERE_RADIUS = 1.065;
const folds = [
  [-0.12, 0.15, 0.075], [0.64, 0.07, 0.056], [1.32, 0.125, 0.065],
  [1.82, 0.065, 0.084], [2.85, 0.145, 0.064], [3.27, 0.10, 0.053],
  [4.84, 0.115, 0.068],
];
const limb = Float32Array.from({ length: bins }, (_, i) => {
  const a = i / binScale;
  let r = SPHERE_RADIUS;
  for (const [angle, depth, width] of folds) {
    r -= depth * Math.exp((cos(a - angle) - 1) / (width * width));
  }
  return r;
});

export function sphereContour(a) {
  return interpolate(limb, a);
}

function interpolate(radii, a) {
  const f = a * binScale + bins * 2;
  const i = Math.floor(f);
  return radii[i % bins] * (1 - (f - i)) + radii[(i + 1) % bins] * (f - i);
}
