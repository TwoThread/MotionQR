// Nova scanner: camera -> NovaReader -> redeem the single-use token.

import { NovaReader } from "./reader.js";
import { PREFIX } from "./codec.js";
import { STATUS_TEXT, redeem } from "../common.js";

const N = 192; // analysis resolution
const CROP = 0.86; // matches the dashed circle (7% inset)
const REPEAT_MS = 4000;

const $ = (id) => document.getElementById(id);
const video = $("video");
const scratch = document.createElement("canvas");
scratch.width = scratch.height = N;
const g = scratch.getContext("2d", { willReadFrequently: true });
const reader = new NovaReader();

let busy = false;
let lastToken = null;
let lastAt = 0;
let fpsN = 0;
let fpsT = performance.now();

function show(text, kind) {
  $("result").textContent = text;
  $("result").className = `flash ${kind}`;
}

async function onToken(token) {
  const now = Date.now();
  if (busy || (token === lastToken && now - lastAt < REPEAT_MS)) return;
  lastToken = token;
  lastAt = now;
  busy = true;
  show("נמצא קוד, בודק מול השרת…", "info");
  const status = await redeem(PREFIX + token);
  const [msg, kind] = STATUS_TEXT[status] ?? STATUS_TEXT.error;
  show(msg, kind);
  if (navigator.vibrate) navigator.vibrate(status === "ok" ? 80 : [40, 60, 40]);
  reader.reset();
  setTimeout(() => {
    busy = false;
    show("מחפש קוד…", "info");
  }, 2500);
}

function processFrame() {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w) return;
  const side = Math.min(w, h) * CROP;
  g.drawImage(video, (w - side) / 2, (h - side) / 2, side, side, 0, 0, N, N);
  const { view, token } = reader.push(g.getImageData(0, 0, N, N).data, N);
  $("meter").style.width = `${Math.round(reader.progress * 100)}%`;
  if (!busy) {
    if (!view) show("מחפש קוד… כוון אל הכדור", "info");
    else if (reader.progress > 0) show("קורא…", "info");
  }
  if (token) onToken(token);
  fpsN++;
  const t = performance.now();
  if (t - fpsT > 1000) {
    $("info").textContent = `${w}x${h} · ${Math.round((fpsN * 1000) / (t - fpsT))} fps`;
    fpsT = t;
    fpsN = 0;
  }
}

function loop() {
  if ("requestVideoFrameCallback" in HTMLVideoElement.prototype) {
    const cb = () => {
      processFrame();
      video.requestVideoFrameCallback(cb);
    };
    video.requestVideoFrameCallback(cb);
  } else {
    let lastTime = -1;
    const tick = () => {
      if (video.currentTime !== lastTime) {
        lastTime = video.currentTime;
        processFrame();
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
}

$("start").addEventListener("click", async () => {
  if (!navigator.mediaDevices?.getUserMedia) {
    show("הדפדפן לא תומך במצלמה (צריך HTTPS)", "bad");
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
    });
    video.srcObject = stream;
    await video.play();
    $("start").classList.add("hidden");
    show("מחפש קוד… כוון אל הכדור", "info");
    loop();
  } catch (err) {
    show(`אין גישה למצלמה: ${err.name}`, "bad");
  }
});
