// Nova scanner: camera (or a recorded clip) -> NovaReader -> redeem the
// single-use token. An overlay shows what the reader sees.

import { NovaReader } from "./reader.js";
import { PREFIX } from "./codec.js";
import { STATUS_TEXT, redeem } from "../common.js";

const N = 256; // analysis resolution (high enough for a code ~2 m away)
const CROP = 0.96; // nearly the whole view, so the code can be read up close (matches the 2% inset circle)
const REPEAT_MS = 4000;

const HINTS = {
  none: "מחפש את הענן… כוון אל המסך",
  close: "קרוב מדי: התרחק עד שכל הענן בתוך העיגול",
  small: "רחוק מדי: התקרב קצת",
  shape: "מחפש את הענן… החזק יציב מול המסך",
  contrast: "הענן לא ברור: נסה להוריד את בהירות המסך או להתקרב",
  turning: "נקרא! מוודא שהענן חי ומסתובב…",
  still: "✗ הענן לא זז: נראה כמו תמונה או צילום מסך",
};

const $ = (id) => document.getElementById(id);
const video = $("video");
const overlay = $("overlay").getContext("2d");
const scratch = document.createElement("canvas");
scratch.width = scratch.height = N;
const g = scratch.getContext("2d", { willReadFrequently: true });
const reader = new NovaReader();

// Diagnostics: every 2 s while scanning, post timing and detection
// counters to /api/telemetry. No images, tokens or identifiers. On by
// default while the scanner is being tuned; /nova-scan?diag=0 turns it off.
const DIAG = new URLSearchParams(location.search).get("diag") !== "0";
const diag = {
  session: Math.random().toString(36).slice(2, 10),
  start: 0, // camera or clip start (performance.now)
  events: {}, // first cloud / first decode / accepted / redeemed, ms after start
  camera: null,
  win: null,
};
function diagWindow() {
  return { frames: 0, grabMs: 0, readMs: 0, maxMs: 0, reasons: {}, radius: 0, peak: 0, corr: 0, corrN: 0, decoded: 0, errors: {}, rate: null, gapMax: 0, last: 0 };
}
function diagEvent(name) {
  if (DIAG && diag.events[name] === undefined) diag.events[name] = Math.round(performance.now() - diag.start);
}
function diagSend(extra = {}) {
  const w = diag.win;
  if (!DIAG || !w || !w.frames) return;
  const body = {
    session: diag.session,
    t: Math.round(performance.now() - diag.start),
    camera: diag.camera,
    frames: w.frames,
    fps: Math.round((w.frames * 1000) / 2000),
    grabMs: Math.round(w.grabMs / w.frames),
    readMs: Math.round(w.readMs / w.frames),
    maxMs: Math.round(w.maxMs),
    gapMaxMs: Math.round(w.gapMax),
    reasons: w.reasons,
    radiusPct: Math.round((100 * w.radius) / Math.max(1, w.reasons.ok || 0) / N),
    peak: Math.round(w.peak / Math.max(1, w.reasons.ok || 0)),
    corr: w.corrN ? Math.round((100 * w.corr) / w.corrN) / 100 : null,
    decoded: w.decoded,
    errors: w.errors,
    rate: w.rate,
    events: diag.events,
    ...extra,
  };
  diag.win = diagWindow();
  fetch("/api/telemetry", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive: true }).catch(() => {});
}
function diagStart() {
  if (!DIAG) return;
  diag.start = performance.now();
  diag.events = {};
  diag.win = diagWindow();
  clearInterval(diag.timer);
  diag.timer = setInterval(() => diagSend(), 2000);
}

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
  diagEvent("accepted");
  const status = await redeem(PREFIX + token);
  diagEvent("redeemed");
  diagSend({ status });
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
}

function processFrame() {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w) return;
  const t0 = performance.now();
  const side = Math.min(w, h) * CROP;
  g.drawImage(video, (w - side) / 2, (h - side) / 2, side, side, 0, 0, N, N);
  const pixels = g.getImageData(0, 0, N, N).data;
  const t1 = performance.now();
  const { view, token, waiting } = reader.push(pixels, N, t1);
  const t2 = performance.now();
  const reason = waiting || (view ? (view.stable ? "ok" : view.reason) : "none");
  counts[reason] = (counts[reason] || 0) + 1;
  if (DIAG && diag.win) {
    const d = diag.win;
    d.frames++;
    d.grabMs += t1 - t0;
    d.readMs += t2 - t1;
    d.maxMs = Math.max(d.maxMs, t2 - t0);
    if (d.last) d.gapMax = Math.max(d.gapMax, t0 - d.last);
    d.last = t0;
    const key = view?.profile ? "ok" : reason;
    d.reasons[key] = (d.reasons[key] || 0) + 1;
    if (waiting) d.reasons[waiting] = (d.reasons[waiting] || 0) + 1;
    if (view?.profile) {
      d.radius += view.radius;
      d.peak += view.peak;
      diagEvent("cloud");
    }
    const st = reader.stats;
    if (st.corr !== null) (d.corr += st.corr), d.corrN++;
    if (st.decoded) {
      d.decoded++;
      d.errors[st.errors] = (d.errors[st.errors] || 0) + 1;
      diagEvent("decoded");
    }
    if (st.rate !== null) d.rate = Math.round(st.rate * 100) / 100;
  }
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

// Phone cameras pointed at a bright screen tend to clip it to white, which
// washes out the paler particles. Where the browser allows it, turn the
// exposure down a little.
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
    const track = stream.getVideoTracks()[0];
    await tameExposure(track);
    const set = track.getSettings?.() ?? {};
    diag.camera = { w: set.width, h: set.height, fps: set.frameRate, exposure: set.exposureMode, focus: set.focusMode, comp: set.exposureCompensation };
    video.srcObject = stream;
    video.loop = false;
    await video.play();
    $("start").classList.add("hidden");
    show(HINTS.none, "info");
    diagStart();
    loop();
  } catch (err) {
    show(`אין גישה למצלמה: ${err.name}`, "bad");
  }
});

if (DIAG) $("info").textContent = "אבחון פעיל: נתוני זמנים בלבד (בלי תמונות) נשלחים לשרת. לכיבוי: ?diag=0";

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
    diag.camera = { clip: true };
    diagStart();
    loop();
  } catch (err) {
    show(`לא הצלחתי לנגן את הסרטון: ${err.name}`, "bad");
  }
});
