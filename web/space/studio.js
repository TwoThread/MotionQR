// Space Studio: design, export and scan Space codes. Based on Orbit Studio.
import { SpaceCamera } from "./camera.js";
import { DEFAULT, draw, SHAPES, MOTIONS, PALETTES, lowContrast } from "./art.js";
import { sphereGradient } from "./sphere.js";
import { MIN_PATTERNS, PATTERNS, newId, patterns, validId } from "./format.js";
import { SpaceReader } from "./reader.js";
import { SecureCodes } from "./secure.js";
import { Stream } from "./travel.js";
import { seal, unseal } from "./vault.js";
import { framePixels, grayscale, redeem } from "../js/common.js";

const $ = id => document.getElementById(id);
const art = $("art"), g = art.getContext("2d");
const video = $("video"), scratch = document.createElement("canvas");
const KEY = "motionqr.space.v1.";
const NEED_KEY = "motionqr.space.need";
let design = { ...DEFAULT }, id = newId(), frames = patterns(id);
let paused = matchMedia("(prefers-reduced-motion: reduce)").matches;
let seconds = 0.3, motionTime = 0.3, last = 0, scanning = false, session = null;
let saving = false, recording = false;
let view = "design"; // or "secure" or "scan"
let blank = false; // no signed code to show
const say = (msg, tone = "") => {
  $("notice").textContent = msg;
  $("notice").dataset.tone = tone;
};

function read(key) {
  return JSON.parse(localStorage.getItem(KEY + key));
}

function library() {
  const menu = $("library");
  menu.replaceChildren(new Option("Unsaved design", ""));
  try {
    for (const name of Object.keys(localStorage).sort()) {
      if (!name.startsWith(KEY)) continue;
      const code = name.slice(KEY.length);
      if (!validId(code)) continue;
      const item = read(code);
      menu.add(new Option(item.design.shape + " · " + code.slice(0, 8), code));
    }
    const current = read(id);
    menu.value = current ? id : "";
    $("save").textContent = current?.note ? "Unlock note" : "Add private note";
  } catch {
    say("Storage is unavailable. Use a normal browser window.");
  }
  menu.options[0].disabled = !!menu.value;
  $("tag").textContent = "ID / " + id.slice(0, 8).toUpperCase();
}

function repaint() {
  if (blank) {
    g.fillStyle = "#070a14";
    g.fillRect(0, 0, art.width, art.height);
    return;
  }
  draw(g, frames, design, seconds, motionTime);
}

function palette() {
  return design.colors?.[design.shape] ?? PALETTES[design.shape];
}

function syncColors() {
  const colors = palette();
  for (const key of Object.keys(colors)) {
    $(key).value = $(key + "Hex").value = colors[key];
  }
  const stops = design.shape === "Sphere" ? sphereGradient(colors) : [colors.start, colors.end];
  $("gradientPreview").style.background = `linear-gradient(90deg, ${stops.join(", ")})`;
  $("contrast").hidden = !lowContrast(colors);
}

function setColors(colors) {
  design.colors ??= {};
  const defaults = PALETTES[design.shape];
  if (Object.keys(defaults).every(key => colors[key] === defaults[key])) delete design.colors[design.shape];
  else design.colors[design.shape] = colors;
  syncColors();
  repaint();
}

for (const key of Object.keys(PALETTES.Cloud)) {
  const picker = $(key), hex = $(key + "Hex");
  picker.oninput = () => setColors({ ...palette(), [key]: picker.value });
  hex.onfocus = () => hex.select();
  hex.oninput = () => {
    const value = hex.value.replace(/^#/, "").toLowerCase();
    if (/^[0-9a-f]{6}$/.test(value)) setColors({ ...palette(), [key]: "#" + value });
  };
  hex.onblur = () => { hex.value = palette()[key]; };
  hex.onkeydown = e => { if (e.key === "Enter") hex.blur(); };
}
$("resetColors").onclick = () => setColors(PALETTES[design.shape]);

function sync() {
  syncColors();
  $("speed").value = design.speed;
  for (const key of ["shape", "motion"]) {
    for (const btn of $(key).children) btn.setAttribute("aria-pressed", String(design[key] === btn.value));
  }
  $("readSpeed").textContent = design.speed.toFixed(1) + "×";
  $("pause").textContent = paused ? "Play" : "Pause";
  repaint();
}

function switchCode(key) {
  stop();
  id = key;
  frames = patterns(id);
  design = { ...DEFAULT, ...read(id)?.design };
  library();
  sync();
  say("");
}

for (const [key, options] of [["shape", SHAPES], ["motion", MOTIONS]]) {
  for (const name of options) {
    const btn = document.createElement("button");
    btn.value = btn.textContent = name;
    btn.onclick = () => { design[key] = name; sync(); };
    $(key).append(btn);
  }
}
$("speed").oninput = e => {
  design.speed = Number(e.target.value);
  $("readSpeed").textContent = design.speed.toFixed(1) + "×";
  repaint();
};
// How many patterns a scan reads before it accepts a code. Remembered in
// this browser, and applied at once when a scan is running.
let need = MIN_PATTERNS;
function setNeed(value) {
  need = Math.min(PATTERNS, Math.max(MIN_PATTERNS, Math.round(Number(value)) || MIN_PATTERNS));
  $("need").value = need;
  $("readNeed").textContent = need + " of " + PATTERNS;
  if (session) session.reader.need = need;
}
try { setNeed(localStorage.getItem(NEED_KEY)); } catch { setNeed(MIN_PATTERNS); }
$("need").oninput = e => {
  setNeed(e.target.value);
  try { localStorage.setItem(NEED_KEY, need); } catch { /* not remembered */ }
};
$("new").onclick = () => switchCode(newId());
$("library").onchange = e => switchCode(e.target.value);
$("pause").onclick = () => { paused = !paused; sync(); };

function vault(key, create) {
  const lock = $("lock"), form = $("vault");
  form.reset();
  $("error").textContent = "";
  $("title").textContent = create ? "Add a private note" : "Unlock this mark";
  $("help").textContent = create ? "The note stays encrypted in this browser. There is no passphrase recovery."
    : "ID " + key.slice(0, 8) + " matched a note in this browser.";
  $("noteLabel").hidden = $("note").disabled = !create;
  $("confirmLabel").hidden = $("confirm").disabled = !create;
  $("passLabel").hidden = false;
  $("submit").hidden = false;
  $("submit").textContent = create ? "Save and lock" : "Unlock";
  $("close").textContent = "Cancel";
  lock.showModal();
  lock.onclose = () => {
    form.reset();
    $("help").textContent = "";
    form.onsubmit = null;
  };
  form.onsubmit = async e => {
    e.preventDefault();
    if (saving) return;
    saving = true;
    $("submit").disabled = $("close").disabled = true;
    try {
      if (create) {
        if ($("secret").value !== $("confirm").value) throw new Error("Passphrases do not match.");
        const note = await seal(key, $("note").value, $("secret").value);
        localStorage.setItem(KEY + key, JSON.stringify({ design, note }));
        library();
        lock.close();
        say("Locked in this browser. Export the animation to display it elsewhere.");
      } else {
        const message = await unseal(key, read(key).note, $("secret").value);
        if (document.hidden || !lock.open) return lock.close();
        form.reset();
        $("title").textContent = "Private note";
        $("help").textContent = message;
        $("passLabel").hidden = $("submit").hidden = true;
        $("close").textContent = "Lock";
        $("error").textContent = "";
        $("close").focus();
      }
    } catch (err) {
      $("error").textContent = create ? err.message : "Could not unlock the note. Check the passphrase.";
    } finally {
      $("submit").disabled = $("close").disabled = saving = false;
    }
  };
}
$("lock").oncancel = e => { if (saving) e.preventDefault(); };
$("close").onclick = () => $("lock").close();
$("save").onclick = () => {
  try {
    if (!crypto.subtle) return say("Private notes require HTTPS or localhost.");
    const item = read(id);
    stop();
    if (!item?.note) return vault(id, true);
    $("test").click();
  } catch {
    say("Private notes require browser storage.");
  }
};
$("store").onclick = () => {
  stop();
  try {
    const item = read(id);
    localStorage.setItem(KEY + id, JSON.stringify({ ...item, design }));
    say(item?.note ? "Design saved. Your locked note is unchanged." : "Design saved in this browser.");
    library();
  } catch {
    say("Cannot save here. Check this browser’s storage settings.");
  }
};

// Use the same optical reader for the preview, camera and exported videos.
function stop() {
  if (session?.callback != null) video.cancelVideoFrameCallback?.(session.callback);
  session = null;
  $("guide").hidden = true;
  $("rate").textContent = "";
  video.srcObject?.getTracks().forEach(track => track.stop());
  video.srcObject = null;
  video.pause();
  if (video.hasAttribute("src")) {
    URL.revokeObjectURL(video.src);
    video.removeAttribute("src");
    video.load();
  }
  video.hidden = true;
  art.hidden = false;
  $("camera").textContent = "Start camera";
  $("test").textContent = "Test scan";
  $("pause").disabled = false;
}

function sample(now) {
  const source = session.preview ? art : video;
  if (!session.camera && source === video && (!video.videoWidth || video.readyState < 2)) return;
  session.start ??= performance.now();
  session.progressAt ??= now;
  const result = session.camera ? session.camera.poll(video, scratch, now)
    : session.reader.push(grayscale(framePixels(source, scratch, 480)), 480, now);
  if (session.camera) {
    const lastFrame = session.camera.lastFrame;
    if (lastFrame !== now) {
      if (!session.stalled && now - (lastFrame ?? session.start) > 1500) {
        session.stalled = true;
        $("rate").textContent = "Waiting for camera frames";
        say("The camera feed has stalled. Tap Stop, then Start camera to retry.");
      }
      return;
    }
    if (session.stalled || session.fpsAt == null) {
      $("rate").textContent = "Camera active";
      if (session.stalled) say("Looking for a Space code…");
      session.stalled = false;
      session.samples = 0;
      session.fpsAt = now;
    } else session.samples++;
    const guide = $("guide"), target = session.camera.target;
    if (target) {
      const x = (target.x - 240) / 384 * 100, y = (target.y - 240) / 384 * 100;
      guide.style.transform = `translate(${x}%, ${y}%) scale(${target.r * 2.45 / 384})`;
      guide.classList.add("tracking");
    } else {
      guide.style.transform = "";
      guide.classList.remove("tracking");
    }
    if (now - session.fpsAt >= 1000) {
      const fps = Math.round(1000 * session.samples / (now - session.fpsAt));
      $("rate").textContent = fps + " fps" + (fps < 20 ? " · Motion scanning needs 20+ fps. Try brighter lighting." : "");
      session.samples = 0;
      session.fpsAt = now;
    }
    if (now - session.progressAt > 1400 && !session.hint) {
      session.hint = true;
      say(session.count && now - session.camera.reader.detected < 1400
        ? "If the dots look washed out, lower the brightness on the other screen."
        : "Keep the whole animation in view. If it looks small or blurry, move a little closer.");
    }
  }
  if (!result) return;
  const { key, count, total } = result;
  if (!key) {
    if (count !== session.count) {
      session.progressAt = now;
      session.hint = false;
      session.count = count;
      say(count + " of " + total + " patterns. Hold steady…");
    }
    return;
  }
  const elapsed = ((performance.now() - session.start) / 1000).toFixed(2);
  const timing = total + " patterns, read in " + elapsed + " s";
  stop();
  say("Scan complete · " + timing);
  if (view === "secure") return verify(key, timing);
  try {
    const match = read(key);
    if (match?.note) vault(key, false);
    else if (match) say("Saved design matched · " + key.slice(0, 8).toUpperCase() + " · " + timing);
    else if (key === id) say("Scan passed · " + timing);
    else verify(key, timing);
  } catch {
    verify(key, timing);
  }
}

// Only the server can tell a genuine code from a copy, an old one or a
// forgery. Without its answer a code is never shown as valid.
const VERDICTS = {
  ok: "✓ Genuine code, used now",
  already_used: "✗ This code was already used",
  expired: "✗ This code has expired",
  unknown: "✗ Not a signed code",
  error: "✗ Could not reach the server. Not verified"
};
let checks = 0;
async function verify(key, timing) {
  const check = ++checks;
  say("Checking with the server…");
  const status = await redeem("SP:" + key);
  if (check !== checks || session) return;
  const verdict = VERDICTS[status] ?? VERDICTS.error;
  say(verdict + " · " + key.slice(0, 8).toUpperCase() + " · " + timing, status === "ok" ? "" : "bad");
}

const SCREEN_KEY = "motionqr.space.screen";
let screenKey = "";
try { screenKey = localStorage.getItem(SCREEN_KEY) ?? ""; } catch { /* asked for each time */ }
const REPORTS = {
  ready: "Ready to scan.",
  scanned: "✓ Scanned. This is a new code.",
  expired: "Ready to scan.",
  offline: "No connection to the server. Trying again…",
  key: "This server needs a screen key to show codes."
};
const secure = new SecureCodes({
  key: () => screenKey,
  show(token) {
    if (view !== "secure") return;
    blank = !token;
    if (token && frames instanceof Stream) frames.change(patterns(token), seconds);
    else if (token) frames = new Stream(patterns(token));
    repaint();
  },
  report(event, { scans, demo }) {
    // Leave a scan's verdict on the screen; the counter shows the rest.
    if (!session && !(event === "expired" && $("notice").textContent)) say(REPORTS[event], event === "offline" || event === "key" ? "bad" : "");
    $("scans").textContent = scans;
    $("keyForm").hidden = event !== "key";
    $("demo").hidden = !demo;
    $("test").disabled = blank;
  }
});
setInterval(() => { $("left").textContent = secure.secondsLeft === null ? "…" : secure.secondsLeft + " s"; }, 250);
$("keyForm").onsubmit = e => {
  e.preventDefault();
  screenKey = $("screenKey").value.trim();
  $("keyForm").reset();
  try { localStorage.setItem(SCREEN_KEY, screenKey); } catch { /* asked for each time */ }
  secure.start();
};

function mode(next) {
  stop();
  checks++;
  secure.stop();
  view = next;
  scanning = view === "scan";
  for (const [name, section] of [["design", "designer"], ["secure", "secure"], ["scan", "scanner"]]) {
    $(section).hidden = view !== name;
    $(name + "Tab").setAttribute("aria-pressed", String(view === name));
  }
  $("pause").parentElement.hidden = scanning;
  $("pause").hidden = view === "secure";
  $("test").disabled = false;
  $("tag").textContent = view === "secure" ? "SIGNED" : "ID / " + id.slice(0, 8).toUpperCase();
  say("");
  blank = view === "secure";
  if (view === "secure") {
    paused = false;
    secure.start();
  } else frames = patterns(id);
  sync();
}
for (const name of ["design", "secure", "scan"]) $(name + "Tab").onclick = () => mode(name);
$("test").onclick = () => {
  if (session) { stop(); say(""); return; }
  paused = false;
  sync();
  session = { reader: new SpaceReader(need), preview: true, start: performance.now() };
  $("test").textContent = "Stop scan";
  $("pause").disabled = true;
  say("Reading the animation…");
};

async function start(file) {
  stop();
  const camera = file ? null : new SpaceCamera(need);
  const active = { reader: camera?.reader ?? new SpaceReader(need), camera, samples: 0 };
  session = active;
  $("camera").textContent = "Stop";
  say("Looking for a Space code…");
  try {
    if (file) video.src = URL.createObjectURL(file);
    else {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
        facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }
      } });
      if (session !== active) return stream.getTracks().forEach(track => track.stop());
      video.srcObject = stream;
      $("rate").textContent = "Starting camera…";
    }
    art.hidden = true;
    video.hidden = false;
    $("guide").style.transform = "";
    $("guide").classList.remove("tracking");
    $("guide").hidden = !active.camera;
    await video.play();
    if (session !== active || camera || !video.requestVideoFrameCallback) return;
    const onFrame = (now, metadata) => {
      if (session !== active) return;
      // Use the frame timestamp so a busy UI thread does not distort
      // the motion interval. Queue the next callback before decoding.
      active.callback = video.requestVideoFrameCallback(onFrame);
      sample(Number.isFinite(metadata?.mediaTime) ? metadata.mediaTime * 1000 : now);
    };
    active.callback = video.requestVideoFrameCallback(onFrame);
  } catch {
    if (session !== active) return;
    stop();
    say(file ? "Could not play that video." : "Camera unavailable. Check permissions or open a video.");
  }
}
video.onended = () => { if (session) { stop(); say("No complete code found. Try a longer clip."); } };
$("camera").onclick = () => { if (session) { stop(); say(""); } else start(); };
$("import").onclick = () => $("file").click();
$("file").onchange = e => {
  const file = e.target.files[0];
  if (file) start(file);
  e.target.value = "";
};
window.addEventListener("pagehide", stop);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (session) { stop(); say("Scan stopped."); }
    if ($("lock").open && !saving) $("lock").close();
  }
});

$("export").onclick = () => {
  if (recording) return;
  if (!art.captureStream || !window.MediaRecorder) return say("This browser cannot export a video.");
  stop();
  const wasPaused = paused, chunks = [];
  const stream = art.captureStream(60);
  const type = ["video/mp4", "video/webm"].find(t => MediaRecorder.isTypeSupported(t));
  const finish = () => {
    stream.getTracks().forEach(track => track.stop());
    recording = false;
    paused = wasPaused;
    for (const el of document.querySelectorAll("main button, main input, select, nav button")) el.disabled = false;
    sync();
  };
  try {
    const recorder = new MediaRecorder(stream, { mimeType: type || "", videoBitsPerSecond: 32000000 });
    let failed = false;
    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    recorder.onerror = () => { failed = true; };
    recorder.onstop = () => {
      finish();
      if (failed || !chunks.length) return say("Recording failed. Keep the tab visible and try again.");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob(chunks, { type: recorder.mimeType }));
      link.download = "space-" + id.slice(0, 8) + (recorder.mimeType.includes("mp4") ? ".mp4" : ".webm");
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      say("Video exported. Your note stays in this browser.");
    };
    recording = true;
    paused = false;
    for (const el of document.querySelectorAll("main button, main input, select, nav button")) el.disabled = true;
    say("Recording six seconds. Keep this tab visible…");
    recorder.start();
    setTimeout(() => { if (recorder.state === "recording") recorder.stop(); }, 6000);
  } catch {
    finish();
    say("This browser could not start recording.");
  }
};

let sampledAt = 0;
function animate(now) {
  if (!paused && !scanning) {
    const dt = Math.min(0.1, (now - last) / 1000);
    seconds += dt;
    motionTime += dt * design.speed;
    repaint();
  }
  last = now;
  const previewDue = session?.preview && now - sampledAt >= 1000 / 32;
  const videoDue = session && !session.camera && !session.preview && !video.requestVideoFrameCallback && video.currentTime !== session.mediaTime;
  if (session?.camera && video.srcObject) {
    try {
      sample(now);
    } catch (error) {
      console.error("Space camera frame failed", error);
      stop();
      say("Could not read the camera image. Restart the camera or open a video.");
    }
  } else if (previewDue || videoDue) {
    if (videoDue) session.mediaTime = video.currentTime;
    sampledAt = now;
    if (session.preview && now - session.start > 6000) {
      stop();
      say("No match. Reload the page and try again.");
    } else sample(now);
  }
  requestAnimationFrame(animate);
}
const initialShape = SHAPES.find(name => window.location.hash === "#" + name.toLowerCase());
if (initialShape) design.shape = initialShape;
library();
sync();
if (window.location?.hash === "#scan") mode("scan");
if (window.location?.hash === "#secure") mode("secure");
requestAnimationFrame(animate);
