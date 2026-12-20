// Shared by the preview, video imports and live camera. Orbit IDs are
// local and never go through the MotionQR token redemption API.
import { grayscale } from "../common.js";
import { Reader } from "./format.js";
import { readMesh } from "./mesh-reader.js";
import { readPhase } from "./reader.js";
import { readDrift, cameraDrift } from "./drift.js";

export class OpticalReader {
  reader = new Reader();
  history = [];
  tracking = {};
  lastRing = -Infinity;
  detected = -Infinity;

  push(pixels, n, now, { preview, camera = false } = {}) {
    const gray = grayscale(pixels);
    // Integrate enough travel to measure even at 60 fps. Keep sampling
    // every frame so a dropped frame doesn't reset the acquisition.
    this.history = this.history.filter(item => now - item.now <= 110 && item.gray.length === gray.length);
    const adjacent = this.history.at(-1);
    let previous = adjacent;
    if (this.reader.total !== 8 || now - this.detected > 450) {
      for (const item of this.history) {
        if (Math.abs(now - item.now - 66) < Math.abs(now - previous.now - 66)) previous = item;
      }
    }
    this.history.push({ gray, now });
    const prev = previous?.gray;
    const group = this.kind === "Drift" && now - this.detected < 800 ? this.reader.group : undefined;
    let phase = null;
    if (preview === "Mesh") phase = readMesh(pixels, n);
    else if (preview === "Drift") phase = readDrift(prev, gray, n, 1, 0, group);
    else if (preview) phase = readPhase(gray, n);
    else {
      const locked = now - this.detected < 450;
      if (!locked || this.kind === "Mesh") phase = readMesh(pixels, n);
      if (!phase && (!locked || this.kind === "Drift")) {
        phase = readDrift(prev, gray, n, 1, 0, group);
        if (!phase && camera) phase = cameraDrift(prev, gray, n, group, this.tracking);
        // Legacy Drift needs adjacent images. At 20 fps a longer
        // baseline can also distinguish a small code in a soft capture.
        const alternate = adjacent !== previous ? adjacent : this.history[0];
        if (!phase && alternate !== previous && alternate.gray !== gray) {
          if (adjacent !== previous) phase = readDrift(alternate.gray, gray, n, 1, 0, group);
          if (!phase && camera && (!locked || now - this.detected > 115)) {
            phase = cameraDrift(alternate.gray, gray, n, group, this.tracking);
          }
        }
      }
      if (!phase && ((locked && this.kind === "Ring") || (!locked && now - this.lastRing > 100))) {
        this.lastRing = now;
        phase = readPhase(gray, n);
      }
    }
    if (!phase) return null;
    this.detected = now;
    this.kind = phase.drift ? "Drift" : phase.mesh ? "Mesh" : "Ring";
    const key = this.reader.push(phase, now);
    return { key, count: key ? phase.total : this.reader.parts.size, total: phase.total, kind: this.kind };
  }
}
