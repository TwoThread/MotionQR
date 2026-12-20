import { ANCHOR, CELLS } from "./format.js";

export const DEFAULT = {
  ink: "#5dfade", accent: "#ad86ff", shape: "Capsule", motion: "Orbit", initials: "BD", speed: 1
};
export const SHAPES = ["Capsule", "Dot", "Diamond"];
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

// The inner rosette is free to move. The data rings hold their sample
// positions through each transition, regardless of the user's animation.
function rosette(g, design, t, gradient) {
  const { motion, initials } = design;
  g.strokeStyle = gradient;
  g.save();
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
  g.fillStyle = "#f8fbff";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.font = "bold 46px system-ui, sans-serif";
  g.fillText(initials, 0, 0, 96);
}

export function draw(g, frames, design, seconds) {
  const { ink, accent, speed, shape, motion } = design;
  const t = seconds * speed;
  const phase = Math.floor(t / 0.8) % 2;
  const fade = Math.min(1, (t % 0.8) / 0.16);
  const scale = g.canvas.width / 800;
  g.save();
  g.scale(scale, scale);
  g.translate(400, 400);
  g.fillStyle = "#070a14";
  g.fillRect(-400, -400, 800, 800);
  const haze = g.createRadialGradient(0, 0, 0, 0, 0, 378);
  haze.addColorStop(0, ink + "08");
  haze.addColorStop(0.39, accent + "2b");
  haze.addColorStop(0.75, ink + "0a");
  haze.addColorStop(1, "#070a1400");
  g.fillStyle = haze;
  g.fillRect(-400, -400, 800, 800);
  const gradient = g.createLinearGradient(-132, -70, 132, 70);
  gradient.addColorStop(0, ink);
  gradient.addColorStop(1, accent);
  rosette(g, design, t, gradient);

  for (let i = 0; i < CELLS.length; i++) {
    const { x, y, ring, angle } = CELLS[i];
    const active = frames[1 - phase][i] * (1 - fade) + frames[phase][i] * fade;
    const sweep = motion === "Wave" ? y / 85 - t * 2 : motion === "Bloom" ? ring - t * 2 : angle - t;
    const tint = (1 + sin(sweep)) / 2;
    // Keep a bright core even when the chosen inks are nearly black.
    const color = mix(ink, accent, tint);
    g.save();
    g.translate(x, y);
    g.rotate(angle);
    g.fillStyle = "#202739";
    mark(g, shape, ring);
    if (active > 0) {
      g.globalAlpha = active;
      g.fillStyle = color;
      mark(g, shape, ring);
      g.globalAlpha *= 0.56;
      g.fillStyle = "#ffffff";
      g.scale(0.78, 0.75);
      mark(g, shape, ring);
    }
    g.restore();
  }
  for (let j = 0; j < 4; j++) {
    g.beginPath();
    const a = TAU * j / 4 + t * 0.29;
    g.arc(0, 0, 362, a, a + 1.15);
    g.strokeStyle = j % 2 ? ink : accent;
    g.lineWidth = 2.5;
    g.stroke();
    circle(g, 362 * cos(a), 362 * sin(a), 5);
    g.fillStyle = "#fff";
    g.fill();
  }
  for (const x of [-ANCHOR, ANCHOR]) for (const y of [-ANCHOR, ANCHOR]) {
    circle(g, x, y, 38);
    g.fillStyle = "#070a14";
    g.fill();
    circle(g, x, y, 30);
    g.lineWidth = 10;
    g.strokeStyle = "#fff";
    g.stroke();
    circle(g, x, y, 13);
    g.fillStyle = "#fff";
    g.fill();
  }
  g.restore();
}
