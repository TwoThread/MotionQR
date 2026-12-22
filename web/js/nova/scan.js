// Nova scanner: camera (or a recorded clip) -> NovaReader -> redeem the
// single-use token. An overlay shows what the reader sees.

import { NovaReader, profileSummary } from "./reader.js";
import { PREFIX } from "./codec.js";
import { STATUS_TEXT, redeem } from "../common.js";

const N = 256; // analysis resolution (high enough for a code ~2 m away)
const CROP = 0.96; // nearly the whole view, so the code can be read up close (matches the 2% inset circle)
// A small (far) cloud is read from a zoomed crop of the full camera frame
// around it, so it keeps enough pixels: the crop is ZOOM_FIT cloud radii wide.
const ZOOM_FIT = 4.2;
const ZOOM_MIN = 160; // smallest crop, in camera pixels
const ZOOM_LOST_MS = 400;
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
  return { zoomed: 0, frames: 0, grabMs: 0, readMs: 0, maxMs: 0, reasons: {}, radius: 0, peak: 0, corr: 0, corrN: 0, decoded: 0, errors: {}, rate: null, gapMax: 0, last: 0, look: null, avg: null, scale: null };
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
    zoomed: w.zoomed,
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
    // What the reader last saw: white-balance gains, the screen's white
    // level, the outline's axis ratio (1 = facing it), and the averaged ring
    // profile it tried to decode, so failed reads can be replayed offline.
    // Sent only from windows with no decode at all, so it never carries a
    // readable token.
    look: w.look,
    scale: w.scale,
    profile: w.decoded ? null : profileSummary(w.avg),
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

let roi = null; // {x, y, side} in camera pixels while zoomed on a far cloud
let roiGood = 0;

function fullView(w, h) {
  const side = Math.min(w, h) * CROP;
  return { x: (w - side) / 2, y: (h - side) / 2, side };
}

/** Follow the cloud: zoom in on a small one, zoom out when it grows or is lost. */
function steer(view, area, w, h, now) {
  const full = fullView(w, h);
  if (view?.profile || view?.reason === "small") {
    const k = area.side / N;
    const cx = area.x + view.cx * k, cy = area.y + view.cy * k, r = view.radius * k;
    roiGood = now;
    const want = Math.max(ZOOM_MIN, r * ZOOM_FIT);
    if (want > full.side * 0.6) {
      roi = null;
      return;
    }
    // Move only when the cloud drifts or changes size, so the crop is steady.
    if (roi) {
      const off = Math.hypot(cx - (roi.x + roi.side / 2), cy - (roi.y + roi.side / 2));
      if (off < roi.side * 0.12 && Math.abs(want / roi.side - 1) < 0.25) return;
    }
    const side = Math.min(want, w, h);
    roi = {
      x: Math.min(w - side, Math.max(0, cx - side / 2)),
      y: Math.min(h - side, Math.max(0, cy - side / 2)),
      side,
    };
  } else if (roi && (view?.reason === "close" || now - roiGood > ZOOM_LOST_MS)) {
    roi = null;
  }
}

let busy = false;
let warmed = null;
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
  }, 1200);
}

function drawOverlay(view, area, w, h) {
  const W = overlay.canvas.width;
  overlay.clearRect(0, 0, W, W);
  if (!view || view.cx === undefined) return;
  // The video shows the centre square of the camera frame (object-fit: cover).
  const shown = Math.min(w, h);
  const k = W / shown;
  const s = area.side / N;
  const x = (area.x + view.cx * s - (w - shown) / 2) * k;
  const y = (area.y + view.cy * s - (h - shown) / 2) * k;
  const r = view.radius * s * k;
  overlay.lineWidth = 2;
  overlay.strokeStyle = view.stable ? "rgba(61,220,132,0.9)" : "rgba(255,176,32,0.8)";
  overlay.beginPath();
  overlay.arc(x, y, r, 0, Math.PI * 2);
  overlay.stroke();
  if (roi) {
    overlay.strokeStyle = "rgba(120,170,255,0.6)";
    overlay.strokeRect((roi.x - (w - shown) / 2) * k, (roi.y - (h - shown) / 2) * k, roi.side * k, roi.side * k);
  }
}

// Diagnostic sample: only when the person presses "שלח דגימה". Records what
// the reader is given (the analysis square, N x N) for SAMPLE_FRAMES frames
// and sends it to /api/sample, so a failed read can be replayed exactly.
const SAMPLE_FRAMES = 60;
let sample = null; // {frames, start} while recording

function recordSample(t) {
  sample.frames.push({ t: Math.round(t - sample.start), roi: !!roi, jpeg: scratch.toDataURL("image/jpeg", 0.85) });
  $("sample").textContent = `מקליט… ${Math.round((100 * sample.frames.length) / SAMPLE_FRAMES)}%`;
  if (sample.frames.length < SAMPLE_FRAMES) return;
  const body = JSON.stringify({ session: diag.session, camera: diag.camera, frames: sample.frames });
  sample = null;
  $("sample").textContent = "שולח…";
  fetch("/api/sample", { method: "POST", headers: { "Content-Type": "application/json" }, body })
    .then((r) => r.json())
    .then((r) => ($("sample").textContent = r.id ? `נשלח ✓ (${r.id})` : "השליחה נכשלה"))
    .catch(() => ($("sample").textContent = "השליחה נכשלה"))
    .finally(() => setTimeout(() => ($("sample").textContent = "שלח דגימה"), 4000));
}

function processFrame() {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w) return;
  const t0 = performance.now();
  const area = roi ?? fullView(w, h);
  g.drawImage(video, area.x, area.y, area.side, area.side, 0, 0, N, N);
  const pixels = g.getImageData(0, 0, N, N).data;
  if (sample) recordSample(t0);
  const t1 = performance.now();
  const { view, token, waiting } = reader.push(pixels, N, t1);
  const t2 = performance.now();
  const reason = waiting || (view ? (view.stable ? "ok" : view.reason) : "none");
  counts[reason] = (counts[reason] || 0) + 1;
  if (DIAG && diag.win) {
    const d = diag.win;
    d.frames++;
    if (roi) d.zoomed++;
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
      d.look = { wb: view.wb.map((g) => Math.round(g * 100) / 100), white: view.bright, axis: Math.round(view.axis * 100) / 100 };
      diagEvent("cloud");
    }
    const st = reader.stats;
    if (reader.rings) d.avg = reader.rings;
    if (st.scale !== null) d.scale = st.scale;
    if (st.corr !== null) (d.corr += st.corr), d.corrN++;
    if (st.decoded) {
      d.decoded++;
      d.errors[st.errors] = (d.errors[st.errors] || 0) + 1;
      diagEvent("decoded");
    }
    if (st.rate !== null) d.rate = Math.round(st.rate * 100) / 100;
  }
  drawOverlay(view, area, w, h);
  steer(view, area, w, h, t2);
  $("meter").style.width = `${Math.round(reader.progress * 100)}%`;
  if (!busy) {
    if (reason === "ok") show("קורא…", "info");
    else if (HINTS[reason]) show(HINTS[reason], reason === "none" || reason === "turning" ? "info" : "warn");
  }
  // Decoded but still proving it is live: open the connection to the
  // server now (a harmless status check), so the redeem that follows does
  // not pay for the handshake or a cold function.
  if (reader.token && reader.token !== warmed && !busy) {
    warmed = reader.token;
    fetch(`/api/token?status=${encodeURIComponent(warmed)}`, { cache: "no-store" }).catch(() => {});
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
    if (DIAG) $("sample").classList.remove("hidden");
    show(HINTS.none, "info");
    diagStart();
    loop();
  } catch (err) {
    show(`אין גישה למצלמה: ${err.name}`, "bad");
  }
});

if (DIAG) $("info").textContent = "אבחון פעיל: נתוני זמנים נשלחים לשרת (בלי תמונות, אלא אם לוחצים \"שלח דגימה\"). לכיבוי: ?diag=0";

// "שלח דגימה": two seconds of what the scanner sees, sent only on this press.
$("sample").addEventListener("click", () => {
  if (sample || !video.videoWidth) return;
  sample = { frames: [], start: performance.now() };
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
    diag.camera = { clip: true };
    diagStart();
    loop();
  } catch (err) {
    show(`לא הצלחתי לנגן את הסרטון: ${err.name}`, "bad");
  }
});
