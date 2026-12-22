import { UniversalCamera } from "./universal.js";
import { tameExposure } from "../nova/scan.js";
import { PREFIX } from "../nova/codec.js";
import { driftPhases } from "./drift-format.js";
import { meshPhases } from "./mesh-format.js";
import { DEFAULT, draw, SHAPES, MOTIONS } from "./art.js";
import { newId, phases } from "./format.js";
import { OpticalReader } from "./optical.js";
import { seal, unseal } from "./vault.js";
import { framePixels, redeem } from "../common.js";


const $ = id => document.getElementById(id);
const art = $("art"), g = art.getContext("2d");
const video = $("video"), scratch = document.createElement("canvas");
const isFlow = shape => shape === "Drift" || shape === "Cloud";
const isParticle = shape => shape === "Mesh" || isFlow(shape);
const personalDefault = { ...DEFAULT, shape: "Cloud" };
const KEY = "motionqr.orbit.v1.";
let design = { ...personalDefault }, id = newId(), frames = phases(id), particles = meshPhases(id), drift = driftPhases(id);
let paused = matchMedia("(prefers-reduced-motion: reduce)").matches;
let seconds = 0.3, motionTime = 0.3, last = 0, scanning = false, session = null;
let saving = false, recording = false;
let verifying = false, display, generation = 0;
const looking = "Looking for Orbit or Nova…";
const say = (msg, error = false) => {
  $("notice").textContent = msg;
  $("notice").toggleAttribute("data-error", error);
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
      if (!/^[a-f0-9]{32}$/.test(code)) continue;
      const item = read(code);
      menu.add(new Option((isParticle(item.design.shape) ? item.design.shape : item.design.initials || "Orbit") + " · " + code.slice(0, 8), code));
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
  draw(g, isFlow(design.shape) ? drift : design.shape === "Mesh" ? particles : frames, design, seconds, motionTime);
}

function sync() {
  $("custom").hidden = isParticle(design.shape);
  $("description").textContent = design.shape === "Cloud"
    ? "The moving blue particles carry your ID. Choose Test scan to read it from the animation."
    : isFlow(design.shape)
    ? "Your ID shapes the motion of the whole surface. Keep the animation playing to scan it."
    : design.shape === "Mesh"
    ? "The moving dots carry eight patterns in 0.8 seconds. Keep the colors intact when sharing."
    : "Four moving rings carry eight patterns in 0.8 seconds.";
  for (const key of ["initials", "ink", "accent", "speed"]) $(key).value = design[key];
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
  frames = phases(id);
  particles = meshPhases(id);
  drift = driftPhases(id);
  design = { ...personalDefault, ...read(id)?.design };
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
for (const key of ["ink", "accent", "initials", "speed"]) {
  $(key).oninput = e => {
    design[key] = key === "speed" ? Number(e.target.value) : e.target.value;
    $("readSpeed").textContent = design.speed.toFixed(1) + "×";
    repaint();
  };
}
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
  generation++;
  session = null;
  $("progress").hidden = true;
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
  art.hidden = scanning || verifying;
  $("finder").hidden = !scanning;
  $("camera").textContent = "Start camera";
  $("test").textContent = "Test scan";
  $("pause").disabled = false;
}

const novaHints = {
  close: "Move back until the whole code fits in the frame.",
  small: "Move closer to the code.",
  contrast: "Lower the display brightness and hold steady.",
  turning: "Nova detected · Checking rotation…",
  still: "The code is still. Play the animation to continue."
};

async function verify({ token, kind }) {
  const label = kind === "Nova" ? "Nova" : "Orbit Cloud";
  stop();
  const attempt = generation;
  say(label + " detected · Checking the code…");
  const status = await redeem(PREFIX + token);
  if (attempt !== generation) return;
  const messages = {
    ok: label + " verified · Code used successfully.",
    already_used: "This code has already been used. Scan the new code.",
    expired: "This code expired. Scan the current code.",
    unknown: "Unrecognized code. Try the current code."
  };
  say(messages[status] ?? "Could not verify the code. Check your connection and try again.", status !== "ok");
  navigator.vibrate?.(status === "ok" ? 80 : [40, 60, 40]);
}

function sample(now) {
  session.start ??= performance.now();
  session.progressAt ??= now;
  const result = session.preview
    ? session.optics.push(framePixels(art, scratch, 480), 480, now, { preview: design.shape })
    : session.camera.poll(video, scratch, now);
  if (session.camera) {
    const lastFrame = session.camera.lastFrame;
    if (lastFrame !== now) {
      if (!session.stalled && now - (lastFrame ?? session.start) > 1500) {
        session.stalled = true;
        $("rate").textContent = session.file ? "Waiting for motion" : "Waiting for camera frames";
        say(session.file ? "Play a moving code to continue." : "The camera feed has stalled. Tap Stop, then Start camera to retry.");
      }
      return;
    }
    if (session.stalled || session.fpsAt == null) {
      $("rate").textContent = session.file ? "Reading video" : "Camera active";
      if (session.stalled) say(looking);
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
    const progress = result?.count ? result.count / result.total
      : now - session.optics.detected < 450 ? (session.count || 0) / (session.total || 1)
      : session.camera.nova.reader.token ? session.camera.nova.reader.progress : 0;
    $("progress").hidden = !progress;
    if (progress) $("progress").firstElementChild.style.transform = "scaleX(" + progress + ")";
    const hint = session.camera.hint;
    if (!result && novaHints[hint] && (hint === "turning" || hint === "still" || now - session.progressAt > 900)) {
      if (session.hint !== hint) say(novaHints[hint]);
      session.hint = hint;
    } else if (now - session.progressAt > 1400 && session.hint !== true) {
      session.hint = true;
      say(session.count && now - session.optics.detected < 1400
        ? "If the dots look washed out, lower the brightness on the other screen."
        : "Keep the whole animation in view. If it looks small or blurry, move a little closer.");
    }
  }
  if (!result) return;
  if (result.token) return verify(result);
  const { key, count, total, kind } = result;
  if (!key) {
    if (count !== session.count || total !== session.total || kind !== session.kind) {
      session.progressAt = now;
      session.hint = false;
      session.count = count;
      session.total = total;
      session.kind = kind;
      say("Orbit " + kind + " · " + count + " of " + total + " patterns. Hold steady…");
    }
    return;
  }
  const elapsed = ((performance.now() - session.start) / 1000).toFixed(2);
  const timing = "Orbit " + kind + " · " + total + "/" + total + " in " + elapsed + " s";
  stop();
  say("Scan complete · " + timing);
  try {
    const match = read(key);
    if (match?.note) vault(key, false);
    else if (match) say("Saved design matched · " + key.slice(0, 8).toUpperCase() + " · " + timing);
    else if (key === id) say("Scan passed · " + timing);
    else say("Code recognized · " + key.slice(0, 8).toUpperCase() + " · " + timing + ". No matching note.");
  } catch {
    say("Code recognized. Browser storage is unavailable.");
  }
}

async function mode() {
  if (recording) return;
  scanning = location.hash === "#scan";
  verifying = location.hash === "#verify";
  const personal = !scanning && !verifying;
  stop();
  if (!verifying) display?.hideVerification();
  $("designer").hidden = !personal;
  $("scanner").hidden = !scanning;
  $("verification").hidden = $("cloud").hidden = $("verifyTransport").hidden = !verifying;
  $("designTab").setAttribute("aria-pressed", String(personal));
  $("scanTab").setAttribute("aria-pressed", String(scanning));
  $("verifyTab").setAttribute("aria-pressed", String(verifying));
  $("pause").parentElement.hidden = !personal;
  say("");
  if (verifying) {
    try {
      display ??= await import("../nova/display.js");
      if (verifying) display.showVerification();
    } catch {
      if (verifying) say("Could not load verification. Check your connection and refresh.", true);
    }
  } else if (personal) {
    if (location.hash === "#cloud") design.shape = "Cloud";
    if (location.hash === "#drift") design.shape = "Drift";
    sync();
  }
}
$("scanTab").onclick = () => { location.hash = "scan"; };
$("verifyTab").onclick = () => { location.hash = "verify"; };
$("designTab").onclick = () => { location.hash = "personal"; };
window.addEventListener("hashchange", mode);
$("test").onclick = () => {
  if (session) { stop(); say(""); return; }
  paused = false;
  sync();
  session = { optics: new OpticalReader(), preview: true, start: performance.now() };
  $("test").textContent = "Stop scan";
  $("pause").disabled = true;
  say("Reading the animation…");
};

async function start(file) {
  stop();
  const camera = new UniversalCamera(document.createElement("canvas"));
  const active = { optics: camera.optics, camera, samples: 0, file: !!file };
  session = active;
  $("camera").textContent = "Stop";
  say(looking);
  try {
    if (file) video.src = URL.createObjectURL(file);
    else {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
        facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }
      } });
      if (session !== active) return stream.getTracks().forEach(track => track.stop());
      video.srcObject = stream;
      void tameExposure(stream.getVideoTracks()[0]);
      $("rate").textContent = "Starting camera…";
    }
    $("finder").hidden = true;
    video.hidden = false;
    $("guide").style.transform = "";
    $("guide").classList.remove("tracking");
    $("guide").hidden = false;
    await video.play();
  } catch {
    if (session !== active) return;
    stop();
    say(file ? "Could not play that video." : "Camera unavailable. Check permissions or open a video.");
  }
}
video.onended = () => { if (session?.file) { stop(); say("No complete code found. Try a longer clip."); } };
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
  const stream = art.captureStream(isFlow(design.shape) ? 60 : 30);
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
      link.download = "orbit-" + id.slice(0, 8) + (recorder.mimeType.includes("mp4") ? ".mp4" : ".webm");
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
  if (isFlow(design.shape) || now - last >= 1000 / 64) {
    if (!paused && !scanning && !verifying) {
      const dt = Math.min(0.1, (now - last) / 1000);
      seconds += dt;
      motionTime += dt * design.speed;
      repaint();
    }
    last = now;
  }
  const previewDue = session?.preview && now - sampledAt >= 1000 / 32;
  if (session?.camera && (video.srcObject || session.file)) {
    try {
      sample(now);
    } catch (error) {
      console.error("Orbit camera frame failed", error);
      stop();
      say("Could not read the camera image. Restart the camera or open a video.");
    }
  } else if (previewDue) {
    sampledAt = now;
    if (session.preview && now - session.start > 6000) {
      stop();
      say("No match. Try another style.");
    } else sample(now);
  }
  requestAnimationFrame(animate);
}
library();
mode();
requestAnimationFrame(animate);
