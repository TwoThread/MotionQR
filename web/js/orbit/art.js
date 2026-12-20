import { drawFlow } from "./flow-art.js";
import { drawMesh } from "./mesh.js";
import { CELLS, LANE_RADII, RIM, INNER, RIM_WIDTH, PHASE_MS, COUNT } from "./format.js";

export const DEFAULT = {
  ink: "#00eaff", accent: "#8733ff", shape: "Mesh", motion: "Orbit", initials: "BD", speed: 1
};
export const SHAPES = ["Mesh", "Drift", "Cloud", "Capsule", "Dot", "Diamond"];
export const MOTIONS = ["Orbit", "Bloom", "Wave"];

const TAU = 2 * Math.PI;
const { sin, cos } = Math;
const mix = (a, b, t) => {
  const channels = [1, 3, 5].map(i => {
    const start = parseInt(a.slice(i, i + 2), 16), end = parseInt(b.slice(i, i + 2), 16);
    return Math.round(start + (end - start) * t);
  });
  return "rgb(" + channels.join(",") + ")";
};

function circle(g, x, y, r) {
  g.beginPath();
  g.arc(x, y, r, 0, TAU);
}

function mark(g, shape, ring) {
  g.save();
  g.beginPath();
  if (shape === "Capsule") {
    const half = 16 + ring * 3;
    g.roundRect(-half, -12, half * 2, 24, 12);
  } else if (shape === "Diamond") {
    g.rotate(Math.PI / 4);
    g.roundRect(-13, -13, 26, 26, 4);
  } else {
    g.arc(0, 0, 14, 0, TAU);
  }
  g.fill();
  g.restore();
}

// Adjacent rings counter-rotate. The gentle variation in their angular
// velocities keeps the turns flowing without moving samples radially.
export function ringAngle(ring, motion, t) {
  const direction = ring % 2 ? -1 : 1;
  const rate = [0.78, 0.61, 0.49, 0.39][ring];
  const beat = motion === "Bloom" ? 0.18 * sin(2.2 * t - ring * 0.8)
    : motion === "Wave" ? 0.29 * sin(1.55 * t - ring * 1.1)
    : 0.10 * sin(1.4 * t + ring);
  return ring * 1.72 + direction * (rate * t + beat);
}

function rosette(g, design, t, gradient) {
  const { motion } = design;
  g.strokeStyle = gradient;
  g.save();
  const breath = 0.985 + 0.045 * sin(2.2 * t);
  g.scale(breath, breath);
  g.rotate(0.14 * sin(t));
  for (let j = 0; j < 24; j++) {
    g.beginPath();
    g.lineWidth = j % 6 === 0 ? 2.1 : 1.1;
    g.globalAlpha = 0.22 + 0.65 * (0.5 + 0.5 * cos(j * 0.28 - t));
    for (let k = 0; k <= 256; k++) {
      const u = k / 256 * TAU;
      const phase = j / 24 * TAU;
      let r;
      if (motion === "Bloom") r = 105 + 27 * cos(6 * u + 0.5 * sin(t)) * cos(phase - t) + 12 * sin(phase + t);
      else if (motion === "Wave") r = 102 + 22 * sin(3 * u + phase - t) + 13 * sin(7 * u + phase + t);
      else r = 103 + 29 * sin(2 * u + phase + t * 0.7) + 13 * cos(3 * u - phase - t);
      g.lineTo(r * cos(u), r * sin(u));
    }
    g.closePath();
    g.stroke();
  }
  g.restore();
}

function monogram(g, initials) {
  g.fillStyle = "#e4f7ff";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.font = "bold 46px system-ui, sans-serif";
  g.fillText(initials, 0, 0, 96);
}

export function draw(g, frames, design, seconds, t = seconds * design.speed) {
  const { ink, accent, shape, motion } = design;

  if (shape === "Drift" || shape === "Cloud") return drawFlow(g, design, frames, seconds, t);

  // Keep the optical clock independent of the decorative speed control.
  const tick = seconds * 1000 / PHASE_MS;
  const phase = Math.floor(tick) % COUNT;
  const blend = Math.min(1, (tick % 1) / (shape === "Mesh" ? 0.18 : 0.38));
  const fade = blend * blend * (3 - 2 * blend);
  if (shape === "Mesh") {
    drawMesh(g, design, t, frames[(phase + COUNT - 1) % COUNT], frames[phase], fade);
    return;
  }
  const previous = frames[(phase + COUNT - 1) % COUNT];
  const scale = g.canvas.width / 800;
  g.save();
  g.scale(scale, scale);
  g.translate(400, 400);
  g.fillStyle = "#070a14";
  g.fillRect(-400, -400, 800, 800);
  const gx = cos(0.86 * t), gy = sin(0.86 * t);
  const haze = g.createRadialGradient(0, 0, 0, 0, 0, 378);
  haze.addColorStop(0, ink + "08");
  haze.addColorStop(0.39, accent + "2b");
  haze.addColorStop(0.75, ink + "0a");
  haze.addColorStop(1, "#070a1400");
  g.fillStyle = haze;
  g.fillRect(-400, -400, 800, 800);
  const gradient = g.createLinearGradient(-146 * gx, -146 * gy, 146 * gx, 146 * gy);
  gradient.addColorStop(0, ink);
  gradient.addColorStop(1, accent);
  rosette(g, design, t, gradient);
  monogram(g, design.initials);

  for (const [ring, radius] of LANE_RADII.entries()) {
    const rotation = ringAngle(ring, motion, t);
    g.save();
    g.rotate(rotation);
    for (let i = ring * 32; i < (ring + 1) * 32; i++) {
      const { x, y, angle } = CELLS[i];
      const active = previous[i] * (1 - fade) + frames[phase][i] * fade;
      const theta = angle + rotation;
      const sweep = motion === "Wave" ? -cos(theta) * radius / 78 - 3 * t
        : motion === "Bloom" ? ring * 1.2 - 2.2 * t + 0.55 * cos(5 * theta)
        : 2 * theta - 2.6 * t + ring * 0.65;
      const tint = (1 + sin(sweep)) / 2;
      const shine = ((1 + cos(sweep - 0.6)) / 2) ** 5;
      const color = mix(ink, accent, tint);
      g.save();
      g.translate(x, y);
      g.rotate(angle);
      const size = 0.90 + 0.09 * active + 0.07 * shine;
      g.scale(size, size);
      g.fillStyle = "#192336";
      mark(g, shape, ring);
      g.fillStyle = color;
      g.globalAlpha = 0.085 + 0.10 * shine + active * 0.79;
      mark(g, shape, ring);
      if (active > 0) {
        // Luminous cores preserve contrast even with dark custom inks.
        g.globalAlpha = active * (0.56 + 0.24 * shine);
        g.fillStyle = "#ffffff";
        g.scale(0.76 + 0.09 * shine, 0.68 + 0.13 * shine);
        mark(g, shape, ring);
      }
      g.restore();
    }
    g.restore();
  }
  // Continuous rims stay bright enough to locate even with dark custom inks.
  const rim = g.createLinearGradient(-RIM * gx, -RIM * gy, RIM * gx, RIM * gy);
  rim.addColorStop(0, mix(ink, "#ffffff", 0.53));
  rim.addColorStop(1, mix(accent, "#ffffff", 0.53));
  g.strokeStyle = rim;
  for (const radius of [RIM, INNER]) {
    circle(g, 0, 0, radius);
    g.lineWidth = radius === RIM ? RIM_WIDTH : 7;
    g.stroke();
  }
  g.restore();
}
