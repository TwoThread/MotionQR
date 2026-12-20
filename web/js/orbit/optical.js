// Shared by the preview, video imports and live camera. Orbit IDs are
// local and never go through the MotionQR token redemption API.
import { grayscale } from "../common.js";
import { Reader } from "./format.js";
import { readMesh } from "./mesh-reader.js";
import { readPhase } from "./reader.js";
import { readDrift, cameraDrift } from "./drift.js";

export class OpticalReader {
  reader = new Reader();
  previous = null;
  last = -Infinity;
  lastRing = -Infinity;
  detected = -Infinity;

  push(pixels, n, now, { preview, camera = false } = {}) {
    if (now - this.last > 130) this.previous = null;
    this.last = now;
    const gray = grayscale(pixels);
    const group = this.kind === "Drift" && now - this.detected < 800 ? this.reader.group : undefined;
    let phase = null;
    if (preview === "Mesh") phase = readMesh(pixels, n);
    else if (preview === "Drift") phase = readDrift(this.previous, gray, n, 1, 0, group);
    else if (preview) phase = readPhase(gray, n);
    else {
      const locked = now - this.detected < 450;
      if (!locked || this.kind === "Mesh") phase = readMesh(pixels, n);
      if (!phase && (!locked || this.kind === "Drift")) {
        phase = readDrift(this.previous, gray, n, 1, 0, group);
        if (!phase && camera) phase = cameraDrift(this.previous, gray, n, group);
      }
      if (!phase && ((locked && this.kind === "Ring") || (!locked && now - this.lastRing > 100))) {
        this.lastRing = now;
        phase = readPhase(gray, n);
      }
    }
    this.previous = gray;
    if (!phase) return null;
    this.detected = now;
    this.kind = phase.drift ? "Drift" : phase.mesh ? "Mesh" : "Ring";
    const key = this.reader.push(phase, now);
    return { key, count: key ? phase.total : this.reader.parts.size, total: phase.total, kind: this.kind };
  }
}
