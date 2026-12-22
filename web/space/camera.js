import { framePixels, grayscale } from "../js/common.js";
import { locate } from "./pose.js";
import { SpaceReader } from "./reader.js";

const SIZE = 480;

// Soft focus can erase saturated dots in grayscale. Keep the brightest
// channel per pixel (blue for the original Night palette) so a gradient
// can change hue without losing the outline.
function brightestChannel(pixels) {
  const light = new Uint8Array(pixels.length / 4);
  for (let i = 0, p = 0; i < light.length; i++, p += 4) {
    light[i] = Math.max(pixels[p], pixels[p + 1], pixels[p + 2]);
  }
  return light;
}

// Keep the video preview full-size. Once a small silhouette is found,
// sample its region directly from the camera's higher-resolution frame.
export class SpaceCamera {
  region = null;
  target = null;
  lastRead = -Infinity;
  lastFrame = null;
  previous = null;
  channel = grayscale;

  constructor(need) {
    this.reader = new SpaceReader(need);
  }

  // Drive live capture from the display clock. A playing camera preview
  // can have a frozen mediaTime or never fire requestVideoFrameCallback.
  // Leave enough slack for a jittery 30 Hz animation loop.
  poll(video, scratch, now) {
    if (!video.videoWidth || video.readyState < 2 || now - this.lastRead < 24) return null;
    this.lastRead = now;
    return this.sample(video, scratch, now);
  }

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

    // The screen can refresh faster than the camera. Do not count a repeated
    // image as a new frame or let it displace useful motion history.
    const words = new Uint32Array(pixels.buffer, pixels.byteOffset, SIZE * SIZE);
    if (this.previous) {
      let i = 0;
      while (i < words.length && words[i] === this.previous[i]) i += 101;
      if (i >= words.length) return null;
    }
    this.previous = words;
    this.lastFrame = now;
    // Stay on the last successful channel. Only retry a missed outline,
    // and feed the motion reader at most once per camera frame.
    let gray = this.channel(pixels);
    let pose = locate(gray, SIZE);
    if (!pose) {
      const alternate = this.channel === grayscale ? brightestChannel : grayscale;
      gray = alternate(pixels);
      pose = locate(gray, SIZE);
      if (pose) {
        this.channel = alternate;
        this.reader.cut(); // Brightness is not comparable across channels.
      }
    }
    const result = this.reader.push(gray, SIZE, now, pose);
    const { target } = this.reader;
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
      if (now - region.seen > 140 || now - Math.max(region.since, this.reader.detected) > 500) {
        this.region = null;
      }
    }
    // Never measure motion across a crop change. Keep validated packets.
    if (this.region !== region) {
      this.reader.cut();
      this.previous = null;
    }
    return result;
  }
}
