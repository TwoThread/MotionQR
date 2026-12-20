import { framePixels } from "../common.js";
import { OpticalReader } from "./optical.js";

const SIZE = 480;

// Keep the video preview full-size. Once a small silhouette is found,
// sample its region directly from the camera's higher-resolution frame.
export class OrbitCamera {
  optics = new OpticalReader();
  region = null;
  target = null;

  sample(video, scratch, now) {
    const side = Math.min(video.videoWidth, video.videoHeight);
    const region = this.region;
    let pixels;
    if (region) {
      const g = scratch.getContext("2d", { willReadFrequently: true });
      const x = (video.videoWidth - side) / 2 + side * region.x;
      const y = (video.videoHeight - side) / 2 + side * region.y;
      const width = side * region.size;
      g.drawImage(video, x, y, width, width, 0, 0, SIZE, SIZE);
      pixels = g.getImageData(0, 0, SIZE, SIZE).data;
    } else pixels = framePixels(video, scratch, SIZE);

    const result = this.optics.push(pixels, SIZE, now, { camera: true });
    const { target, pose } = this.optics;
    this.target = target && region ? {
      x: region.x * SIZE + target.x * region.size,
      y: region.y * SIZE + target.y * region.size,
      r: target.r * region.size
    } : target;
    if (!region && side >= 640 && pose && pose.r < 80) {
      const size = Math.max(SIZE / side, pose.r * 3.8 / SIZE);
      const origin = center => Math.max(0, Math.min(1 - size, center / SIZE - size / 2));
      this.region = { x: origin(pose.x), y: origin(pose.y), size, since: now, seen: now };
    } else if (region) {
      // A brief focus hunt should not keep flipping the sampling scale.
      if (pose) region.seen = now;
      if (now - region.seen > 140 || now - Math.max(region.since, this.optics.detected) > 500) {
        this.region = null;
      }
    }
    // Never measure motion across a crop change. Keep validated packets.
    if (this.region !== region) this.optics.history = [];
    return result;
  }
}
