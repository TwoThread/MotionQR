import { contour as oldContour, meshContour } from "./flow-field.js";

// Find a connected field of dots anywhere in the camera square. Small
// blocks bridge gaps between individual dots even when focus is soft.
function findField(gray, n) {
  const step = 6, w = Math.floor(n / step);
  const active = new Uint8Array(w * w);
  const queue = new Int32Array(w * w);
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
    let low = 255, high = 0;
    for (let j = 0; j < step; j++) {
      const start = (y * step + j) * n + x * step;
      for (let p = start; p < start + step; p++) {
        low = Math.min(low, gray[p]);
        high = Math.max(high, gray[p]);
      }
    }
    if (high - low <= 12 || high <= 19) continue;
    // A white canvas against a dark page can create a connected two-block
    // border after scaling. Require texture across both axes of a bright tile.
    if (high > 155) {
      let across = 0, down = 0;
      const origin = y * step * n + x * step;
      for (let j = 0; j < step; j++) {
        const row = origin + j * n, col = origin + j;
        across += Math.abs(gray[row] - gray[row + step - 1]);
        down += Math.abs(gray[col] - gray[col + (step - 1) * n]);
      }
      if (Math.min(across, down) < 18) continue;
    }
    active[y * w + x] = 1;
  }
  // Exclude thin lines such as a screen bezel or adjacent UI text.
  const raw = active.slice();
  for (let i = 0; i < raw.length; i++) {
    if (!raw[i]) continue;
    if (i < w || i >= raw.length - w || !((i + 1) % w) || !(i % w)) {
      active[i] = 0;
      continue;
    }
    const neighbours = raw[i - 1] + raw[i + 1] + raw[i + w] + raw[i - w]
      + raw[i - w - 1] + raw[i - w + 1] + raw[i + w - 1] + raw[i + w + 1];
    if (neighbours < 5) active[i] = 0;
  }
  const directions = [-w, -1, 1, w];
  let best = 0, field = null;
  for (let i = 0; i < active.length; i++) {
    if (!active[i]) continue;
    let count = 1, sx = 0, sy = 0, moment = 0;
    queue[0] = i;
    active[i] = 0;
    for (let j = 0; j < count; j++) {
      const k = queue[j], x = k % w, y = Math.floor(k / w);
      sx += x;
      sy += y;
      moment += x * x + y * y;
      for (const d of directions) {
        if (!active[k + d]) continue;
        active[k + d] = 0;
        queue[count++] = k + d;
      }
    }
    if (count < 160 || count < best) continue;
    const x = sx / count, y = sy / count;
    const r = Math.sqrt(2 * (moment / count - x * x - y * y));
    if (count < 0.48 * Math.PI * r * r || r > w * 0.52) continue;
    field = { x: (x + 0.5) * step, y: (y + 0.5) * step, r: r * step, angle: 0, aspect: 0, shear: 0 };
    best = count;
  }
  return field;
}

const rays = Array.from({ length: 128 }, (_, i) => {
  const a = 2 * Math.PI * i / 128;
  return { a, x: Math.cos(a), y: Math.sin(a) };
});

// The asymmetric silhouette gives scale and rotation without a border.
// Ignore isolated pixels outside the mesh and reject occluded rays.
// Estimate the paper white from the interior of the candidate only.
// Crops can include dark bezels and bright UI outside the animation.
function paperWhite(gray, n, pose) {
  const histogram = new Uint32Array(256);
  const r = Math.floor(pose.r * 0.55);
  let count = 0;
  for (let y = Math.floor(pose.y) - r; y < pose.y + r; y += 3) {
    for (let x = Math.floor(pose.x) - r; x < pose.x + r; x += 3) {
      if (x < 0 || y < 0 || x >= n || y >= n) continue;
      histogram[gray[y * n + x]]++;
      count++;
    }
  }
  let sum = 0, median = 0;
  for (let i = 0; i < histogram.length; i++) {
    sum += histogram[i];
    if (sum < count / 2) median = i;
    if (sum >= count * 0.98) return median > 110 ? i : 0;
  }
  return 0;
}

export function locateFlow(gray, n) {
  const pose = findField(gray, n);
  if (!pose || pose.r < 44) return null;
  const white = paperWhite(gray, n, pose);
  if (white) {
    pose.cloud = true;
    for (let i = 0; i < gray.length; i++) gray[i] = Math.max(0, white - gray[i]);
  }
  const samples = [];
  for (const { x, y, a } of rays) {
    let count = 0;
    for (let d = Math.ceil(pose.r * 1.24); d > pose.r * 0.68; d--) {
      const u = Math.round(pose.x + d * x), v = Math.round(pose.y + d * y);
      if (u < 1 || v < 1 || u >= n - 1 || v >= n - 1) continue;
      const k = v * n + u;
      const value = Math.max(gray[k], gray[k - 1], gray[k + 1], gray[k - n], gray[k + n]);
      const low = Math.min(gray[k], gray[k - 1], gray[k + 1], gray[k - n], gray[k + n]);
      if (value > 19 && value - low > 7) count++;
      else count = 0;
      if (count >= 2) {
        // A straight screen edge has no moving texture just inside it.
        const m = Math.round(pose.y + (d - 4) * y) * n + Math.round(pose.x + (d - 4) * x);
        const inner = Math.max(gray[m], gray[m + 1], gray[m - 1], gray[m - n], gray[m + n]);
        if (inner < 19) continue;
        samples.push({ x: u, y: v, a, d });
        break;
      }
    }
  }
  if (samples.length < 95) return null;
  const fine = fit(samples, { ...pose }, meshContour);
  if (fine) return fine;
  return fit(samples, pose, oldContour);
}

function fit(samples, pose, contour) {
  const fine = contour === meshContour;
  if (fine) pose.r /= 1.06;
  let best = Infinity;
  for (let i = -22; i <= 22; i++) {
    const angle = i * 0.04;
    let error = 0;
    for (const p of samples) error += Math.min(0.02, (p.d / pose.r - contour(p.a - angle)) ** 2);
    if (error < best) { best = error; pose.angle = angle; }
  }
  // A tilted screen stretches the silhouette along one axis. Fit its
  // second harmonic along with translation, scale and rotation.
  for (let iter = 0; iter < 9; iter++) {
    let dx = 0, dy = 0, dr = 0, da = 0, aspect = 0, shear = 0, weight = 0, residual = 0;
    for (const p of samples) {
      const ux = p.x - pose.x, uy = p.y - pose.y;
      const x = (1 - pose.aspect) * ux - pose.shear * uy;
      const y = (1 + pose.aspect) * uy - pose.shear * ux;
      const d = Math.sqrt(x * x + y * y);
      const a = Math.atan2(y, x) - pose.angle;
      const error = d / pose.r - contour(a);
      const w = 1 / (1 + (error / (iter ? 0.045 : 0.10)) ** 2);
      const gradient = (contour(a + 0.01) - contour(a - 0.01)) * 50;
      dx += w * error * x / d;
      dy += w * error * y / d;
      dr += w * error;
      aspect += w * error * (x * x - y * y) / (d * d);
      shear += w * error * (2 * x * y) / (d * d);
      da -= w * error * gradient;
      weight += w;
      residual += Math.min(0.12, Math.abs(error));
    }
    pose.x += 2 * pose.r * dx / weight;
    pose.y += 2 * pose.r * dy / weight;
    pose.r *= 1 + dr / weight;
    pose.angle += (fine ? 2.0 : 9) * da / weight;
    pose.aspect += 1.6 * aspect / weight;
    pose.shear += 1.6 * shear / weight;
    if (iter === 8 && residual / samples.length > (fine ? 0.05 : 0.045)) return null;
  }
  const det = 1 - pose.aspect ** 2 - pose.shear ** 2;
  if (!Number.isFinite(det) || det < 0.966) return null;
  pose.fine = fine;
  pose.r /= det;
  return pose;
}
