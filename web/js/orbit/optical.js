// Shared by the preview, video imports and live camera. Orbit IDs are
// local and never go through the MotionQR token redemption API.
import { grayscale } from "../common.js";
import { Reader } from "./format.js";
import { readMesh } from "./mesh-reader.js";
import { readPhase } from "./reader.js";
import { readDrift, cameraDrift } from "./drift.js";
import { locateFlow } from "./flow-pose.js";
import { readFlow } from "./flow-reader.js";

export class OpticalReader {
  reader = new Reader();
  history = [];
  tracking = {};
  lastRing = -Infinity;
  detected = -Infinity;

  push(pixels, n, now, { preview, camera = false } = {}) {
    const gray = grayscale(pixels);
    const locked = now - this.detected < 450;
    const group = this.kind === "Drift" && now - this.detected < 800 ? this.reader.group : undefined;
    const motionPreview = preview === "Drift" || preview === "Cloud";
    const search = motionPreview || (!preview && (!locked || this.flow));
    // Keep unmodified pixels for legacy readers when a light field is rejected.
    const flowGray = search ? gray.slice() : gray;
    const pose = search ? locateFlow(flowGray, n) : null;
    this.pose = pose;
    const current = { gray: pose?.cloud ? flowGray : gray, now, pose };
    this.history = this.history.filter(item => now - item.now <= 110 && item.gray.length === gray.length);
    let phase = pose ? readFlow(this.history, current, n, group) : null;
    this.history.push(current);

    // Once a motion packet validates, skip the other formats while
    // tracking. A lost target automatically releases the lock.
    if (phase) this.target = pose;
    else if (motionPreview || (this.flow && locked)) {
      this.target = locked ? pose : null;
      return null;
    } else {
      this.target = null;
      if (preview === "Mesh") phase = readMesh(pixels, n);
      else if (preview) phase = readPhase(gray, n);
      else {
        if (pose && (this.history.length === 1 || now - this.lastRing < 85)) return null;
        if (!locked || this.kind === "Mesh") phase = readMesh(pixels, n);
        if (!phase && (!locked || this.kind === "Drift")) {
          phase = this.legacyDrift(gray, n, now, group, camera, locked);
        }
        if (!phase && ((locked && this.kind === "Ring") || (!locked && now - this.lastRing > 100))) {
          this.lastRing = now;
          phase = readPhase(gray, n);
        }
      }
    }
    if (!phase) return null;
    this.flow = !!phase.flow;
    this.detected = now;
    this.kind = phase.drift ? "Drift" : phase.mesh ? "Mesh" : "Ring";
    const key = this.reader.push(phase, now);
    return { key, count: key ? phase.total : this.reader.parts.size, total: phase.total, kind: phase.flow && pose?.cloud ? "Cloud" : this.kind };
  }

  // Older recordings moved horizontal patches. Preserve their sampling
  // interval and separate camera alignment search.
  legacyDrift(gray, n, now, group, camera, locked) {
    const adjacent = this.history.at(-2);
    if (!adjacent) return null;
    let previous = adjacent;
    if (!locked || this.reader.total !== 8) {
      for (const item of this.history) {
        if (item.gray !== gray && Math.abs(now - item.now - 66) < Math.abs(now - previous.now - 66)) previous = item;
      }
    }
    let phase = readDrift(previous.gray, gray, n, 1, 0, group);
    if (!phase && camera) phase = cameraDrift(previous.gray, gray, n, group, this.tracking);
    const alternate = adjacent !== previous ? adjacent : this.history[0];
    if (!phase && alternate !== previous) {
      if (adjacent !== previous) phase = readDrift(alternate.gray, gray, n, 1, 0, group);
      if (!phase && camera && (!locked || now - this.detected > 115)) {
        phase = cameraDrift(alternate.gray, gray, n, group, this.tracking);
      }
    }
    return phase;
  }
}
