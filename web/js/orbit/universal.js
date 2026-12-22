import { verificationToken } from "./verification.js";
import { OrbitCamera } from "./camera.js";
import { NovaCamera } from "../nova/scan.js";

// One live clock and duplicate-frame check for both readers. Keep independent
// crops: an Orbit silhouette must never displace Nova's smaller sampling area.
export class UniversalCamera extends OrbitCamera {
  constructor(novaCanvas) {
    super();
    this.nova = new NovaCamera(novaCanvas);
  }

  sample(video, scratch, now) {
    const orbit = super.sample(video, scratch, now);
    if (this.lastFrame !== now) return null;
    this.hint = null;
    if (orbit || now - this.optics.detected < 220) {
      if (orbit) this.nova.reader.reset();
      // Recognition of the payload must survive a camera that changes
      // the apparent background polarity. Only the reserved ID can redeem.
      const token = orbit?.key && verificationToken(orbit.key);
      return token ? { kind: "Verification", token } : orbit;
    }

    const { token, waiting, view } = this.nova.sample(video, now);
    if (token) return { kind: "Nova", token };
    if (this.nova.target && !this.target) this.target = this.nova.target;
    this.hint = waiting ?? view?.reason;
    return null;
  }
}
