import { NovaReader } from "./reader.js";

const N = 256; // Analysis resolution for the Nova reader.
const CROP = 0.96; // Leave room to find a nearby cloud.
// A small (far) cloud is read from a zoomed crop of the full camera frame
// around it, so it keeps enough pixels: the crop is ZOOM_FIT cloud radii wide.
const ZOOM_FIT = 4.2;
const ZOOM_MIN = 160; // smallest crop, in camera pixels
const ZOOM_LOST_MS = 400;

function fullView(w, h) {
  const side = Math.min(w, h) * CROP;
  return { x: (w - side) / 2, y: (h - side) / 2, side };
}

// Keep the analysis crop independent of Orbit's 480px motion history.
export class NovaCamera {
  reader = new NovaReader();
  roi = null;
  roiGood = 0;
  target = null;

  constructor(canvas) {
    canvas.width = canvas.height = N;
    this.g = canvas.getContext("2d", { willReadFrequently: true });
  }

  sample(video, now) {
    const { videoWidth: w, videoHeight: h } = video;
    const area = this.roi ?? fullView(w, h);
    this.g.drawImage(video, area.x, area.y, area.side, area.side, 0, 0, N, N);
    const pixels = this.g.getImageData(0, 0, N, N).data;
    const result = this.reader.push(pixels, N, now);
    const { view } = result;
    this.steer(view, area, w, h, now);
    const scale = 480 / Math.min(w, h);
    this.target = view?.profile ? {
      x: 240 + (area.x + view.cx * area.side / N - w / 2) * scale,
      y: 240 + (area.y + view.cy * area.side / N - h / 2) * scale,
      r: view.radius * area.side / N * scale
    } : null;
    return result;
  }

  /** Follow the cloud: zoom in on a small one, zoom out when it grows or is lost. */
  steer(view, area, w, h, now) {
    const full = fullView(w, h);
    if (view?.profile || view?.reason === "small") {
      const k = area.side / N;
      const cx = area.x + view.cx * k, cy = area.y + view.cy * k, r = view.radius * k;
      this.roiGood = now;
      const want = Math.max(ZOOM_MIN, r * ZOOM_FIT);
      if (want > full.side * 0.6) {
        this.roi = null;
        return;
      }
      // Move only when the cloud drifts or changes size, so the crop is steady.
      if (this.roi) {
        const off = Math.hypot(cx - (this.roi.x + this.roi.side / 2), cy - (this.roi.y + this.roi.side / 2));
        if (off < this.roi.side * 0.12 && Math.abs(want / this.roi.side - 1) < 0.25) return;
      }
      const side = Math.min(want, w, h);
      this.roi = {
        x: Math.min(w - side, Math.max(0, cx - side / 2)),
        y: Math.min(h - side, Math.max(0, cy - side / 2)),
        side,
      };
    } else if (this.roi && (view?.reason === "close" || now - this.roiGood > ZOOM_LOST_MS)) {
      this.roi = null;
    }
  }
}

export async function tameExposure(track) {
  try {
    const caps = track.getCapabilities?.() ?? {};
    const want = {};
    if (caps.exposureCompensation) want.exposureCompensation = Math.max(caps.exposureCompensation.min, -1);
    if (caps.focusMode?.includes("continuous")) want.focusMode = "continuous";
    if (Object.keys(want).length) await track.applyConstraints({ advanced: [want] });
  } catch {
    /* not supported here: keep the defaults */
  }
}
