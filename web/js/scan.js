// Scanner page: camera -> motion decoder -> redeem the single-use token.

import { MotionDecoder } from "./decoder.js";
import { STATUS_TEXT, framesToGray, redeem } from "./common.js";

const CROP = 0.88; // matches the 6% inset of the on-screen frame
const DECODE_EVERY = 3; // frames between decode attempts
const REPEAT_MS = 4000; // ignore the same payload again for this long

const $ = (id) => document.getElementById(id);
const video = $("video");
const scratch = document.createElement("canvas");
const decoder = new MotionDecoder(window.jsQR);
const view = $("motion").getContext("2d");
const viewImg = view.createImageData(decoder.n, decoder.n);

let frames = 0;
let lastText = null;
let lastAt = 0;
let busy = false;
let fps = 0;
let fpsT = performance.now();
let fpsN = 0;

function show(text, kind) {
  const el = $("result");
  el.textContent = text;
  el.className = `result flash ${kind}`;
}

async function onDecoded(text) {
  const now = Date.now();
  if (busy || (text === lastText && now - lastAt < REPEAT_MS)) return;
  lastText = text;
  lastAt = now;
  if (!text.startsWith("MQ:")) {
    show(`נמצא קוד, אבל לא של הדמו: ${text.slice(0, 40)}`, "warn");
    return;
  }
  busy = true;
  show("נמצא קוד, בודק מול השרת…", "info");
  const status = await redeem(text);
  const [msg, kind] = STATUS_TEXT[status] ?? STATUS_TEXT.error;
  show(msg, kind);
  if (navigator.vibrate) navigator.vibrate(status === "ok" ? 80 : [40, 60, 40]);
  decoder.reset();
  setTimeout(() => {
    busy = false;
    if (Date.now() - lastAt >= 2500) show("מחפש קוד…", "info");
  }, 2500);
}

function process() {
  decoder.push(framesToGray(video, scratch, decoder.n, CROP));
  fpsN++;
  const t = performance.now();
  if (t - fpsT > 1000) {
    fps = (fpsN * 1000) / (t - fpsT);
    fpsT = t;
    fpsN = 0;
    $("info").textContent = `${video.videoWidth}x${video.videoHeight} · ${fps.toFixed(0)} fps`;
  }
  if (++frames % DECODE_EVERY !== 0) return;
  const res = decoder.decode();
  if (!res) return;
  for (let i = 0; i < res.image.length; i++) {
    const o = i * 4;
    viewImg.data[o] = viewImg.data[o + 1] = viewImg.data[o + 2] = res.image[i];
    viewImg.data[o + 3] = 255;
  }
  view.putImageData(viewImg, 0, 0);
  if (res.text) onDecoded(res.text);
}

function loop() {
  // Process each camera frame exactly once when the browser can tell us.
  if ("requestVideoFrameCallback" in HTMLVideoElement.prototype) {
    const cb = () => {
      process();
      video.requestVideoFrameCallback(cb);
    };
    video.requestVideoFrameCallback(cb);
  } else {
    let lastTime = -1;
    const tick = () => {
      if (video.currentTime !== lastTime) {
        lastTime = video.currentTime;
        process();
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
    show("מחפש קוד… כוון לריבוע הנקודות", "info");
    loop();
  } catch (err) {
    show(`אין גישה למצלמה: ${err.name}`, "bad");
  }
});
