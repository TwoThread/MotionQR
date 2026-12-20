// Nova scanner: camera (or a recorded clip) -> NovaReader -> redeem the
// single-use token. An overlay shows what the reader sees.

import { NovaReader } from "./reader.js";
import { PREFIX } from "./codec.js";
import { STATUS_TEXT, redeem } from "../common.js";

const N = 256; // analysis resolution (high enough for a code ~2 m away)
const CROP = 0.96; // nearly the whole view, so the code can be read up close (matches the 2% inset circle)
const REPEAT_MS = 4000;

const HINTS = {
  none: "מחפש קוד… כוון אל הטבעות",
  close: "קרוב מדי: התרחק עד שכל הטבעות בתוך העיגול",
  small: "רחוק מדי: התקרב קצת",
  shape: "מחפש את הטבעת החיצונית… החזק יציב",
  notch: "לא מוצא את החריץ בטבעת: נסה להוריד את בהירות המסך",
  contrast: "הקשתות לא ברורות: נסה להוריד את בהירות המסך או להתקרב",
  turning: "נקרא! מוודא שהקוד חי ומסתובב…",
  still: "✗ הקוד לא זז: נראה כמו תמונה או צילום מסך",
};

const $ = (id) => document.getElementById(id);
const video = $("video");
const overlay = $("overlay").getContext("2d");
const scratch = document.createElement("canvas");
scratch.width = scratch.height = N;
const g = scratch.getContext("2d", { willReadFrequently: true });
const reader = new NovaReader();

let busy = false;
let lastToken = null;
let lastAt = 0;
let fpsN = 0;
let fpsT = performance.now();
let looping = false;
const counts = {};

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
    show(HINTS.none, "info");
  }, 2500);
}

function drawOverlay(view) {
  const W = overlay.canvas.width;
  overlay.clearRect(0, 0, W, W);
  if (!view || view.cx === undefined) return;
  // The analysed square is the centre CROP of the view.
  const k = (W * CROP) / N;
  const o = (W * (1 - CROP)) / 2;
  const x = o + view.cx * k, y = o + view.cy * k, r = view.radius * k;
  overlay.lineWidth = 2;
  overlay.strokeStyle = view.stable ? "rgba(61,220,132,0.9)" : "rgba(255,176,32,0.8)";
  overlay.beginPath();
  overlay.arc(x, y, r, 0, Math.PI * 2);
  overlay.stroke();
  if (view.marker !== undefined) {
    overlay.strokeStyle = "rgba(255,255,255,0.9)";
    overlay.beginPath();
    overlay.moveTo(x, y);
    overlay.lineTo(x + r * Math.cos(view.marker), y + r * Math.sin(view.marker));
    overlay.stroke();
  }
}

function processFrame() {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w) return;
  const side = Math.min(w, h) * CROP;
  g.drawImage(video, (w - side) / 2, (h - side) / 2, side, side, 0, 0, N, N);
  const { view, token, waiting } = reader.push(g.getImageData(0, 0, N, N).data, N, performance.now());
  const reason = waiting || (view ? (view.stable ? "ok" : view.reason) : "none");
  counts[reason] = (counts[reason] || 0) + 1;
  drawOverlay(view);
  $("meter").style.width = `${Math.round(reader.progress * 100)}%`;
  if (!busy) {
    if (reason === "ok") show("קורא…", "info");
    else if (HINTS[reason]) show(HINTS[reason], reason === "none" || reason === "turning" ? "info" : "warn");
  }
  if (token) onToken(token);
  fpsN++;
  const t = performance.now();
  if (t - fpsT > 1000) {
    const total = Object.values(counts).reduce((p, q) => p + q, 0);
    const mix = Object.entries(counts).map(([k, v]) => `${k} ${Math.round((v * 100) / total)}%`).join(" · ");
    $("info").textContent = `${w}x${h} · ${Math.round((fpsN * 1000) / (t - fpsT))} fps · ${mix}`;
    for (const k of Object.keys(counts)) delete counts[k];
    fpsT = t;
    fpsN = 0;
  }
}

function loop() {
  if (looping) return;
  looping = true;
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

// Phone cameras pointed at a bright screen tend to clip the colours. Where
// the browser allows it, turn the exposure down a little.
async function tameExposure(track) {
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
    await tameExposure(stream.getVideoTracks()[0]);
    video.srcObject = stream;
    video.loop = false;
    await video.play();
    $("start").classList.add("hidden");
    show(HINTS.none, "info");
    loop();
  } catch (err) {
    show(`אין גישה למצלמה: ${err.name}`, "bad");
  }
});

// Read a clip filmed with the phone (useful to test without a live screen).
$("file").addEventListener("change", async () => {
  const file = $("file").files[0];
  if (!file) return;
  video.srcObject = null;
  video.src = URL.createObjectURL(file);
  video.loop = true;
  reader.reset();
  try {
    await video.play();
    show("קורא מהסרטון…", "info");
    loop();
  } catch (err) {
    show(`לא הצלחתי לנגן את הסרטון: ${err.name}`, "bad");
  }
});
