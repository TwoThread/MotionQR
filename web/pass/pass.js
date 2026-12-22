// The pass on a person's phone. Its private key is made here, cannot be
// exported from this browser, and signs every scanned code.
import { icon } from "/admin/js/dom.js";
import { REASONS } from "/admin/js/reasons.js";
import { send } from "/admin/js/request.js";
import { SpaceCamera } from "/space/camera.js";

const $ = id => document.getElementById(id);
const SCAN_MS = 60000;
let pass = null, scanning = null;

/** One small IndexedDB store: it can keep a key object that no code can read. */
const store = (mode, work) => new Promise((resolve, reject) => {
  const open = indexedDB.open("mq-pass", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("pass");
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const change = open.result.transaction("pass", mode), request = work(change.objectStore("pass"));
    change.oncomplete = () => { open.result.close(); resolve(request.result); };
    change.onerror = change.onabort = () => reject(change.error);
  };
});

const cover = (text, kind = "", mark) => { $("cover").className = kind; $("cover").replaceChildren(...(text ? [icon(mark, 72), text] : [])); };
const say = text => { $("notice").textContent = text; };
function ready() {
  $("org").textContent = pass.org;
  $("name").textContent = pass.name;
  $("scan").hidden = false;
}

async function enroll(token) {
  const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const { deviceId, name, org } = await send("/api/access", "pass.enroll", { token, publicKey: await crypto.subtle.exportKey("jwk", publicKey) });
  pass = { deviceId, name, org, privateKey };
  await store("readwrite", box => box.put(pass, "pass"));
  navigator.storage?.persist?.();
}

function stop() {
  cancelAnimationFrame(scanning?.frame);
  scanning = null;
  $("video").srcObject?.getTracks().forEach(track => track.stop());
  $("video").srcObject = null;
  $("scan").textContent = "Scan to enter";
}

async function enter(code) {
  stop();
  cover("Checking…", "", "clock");
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pass.privateKey, new TextEncoder().encode(`mq-enter:${pass.deviceId}:${code}`)));
  const text = btoa(String.fromCharCode(...signature)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  try {
    const { ok, reason, screen } = await send("/api/access", "pass.enter", { deviceId: pass.deviceId, code, signature: text });
    cover(ok ? "Welcome" : "Not allowed", ok ? "yes" : "no", ok ? "check" : "close");
    say(ok ? screen : `${REASONS[reason] ?? "Not allowed"}. ${["already_used", "unknown"].includes(reason) ? "Scan again." : "Ask at the desk if this is a mistake."}`);
    navigator.vibrate?.(ok ? 80 : [60, 60, 60]);
  } catch (error) {
    cover("Not checked", "no", "warn");
    say(error.code === "unknown_device" ? "This pass was replaced or removed. Ask for a new link." : error.message);
  }
}

async function scan() {
  if (scanning) { stop(); cover("Ready", "", "scan"); return say(""); }
  const mine = (scanning = { frame: 0 }), video = $("video");
  $("scan").textContent = "Stop";
  cover("Starting camera…", "", "clock");
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
    if (scanning !== mine) return stream.getTracks().forEach(track => track.stop());
    video.srcObject = stream;
    await video.play();
  } catch {
    if (scanning !== mine) return;
    stop();
    cover("No camera", "", "warn");
    return say("Allow this page to use the camera, then try again.");
  }
  if (scanning !== mine) return;
  cover("");
  say("Keep the whole moving code in view.");
  const reader = new SpaceCamera(), canvas = document.createElement("canvas"), started = performance.now();
  const look = now => {
    if (scanning !== mine) return;
    if (now - started > SCAN_MS) { stop(); cover("Nothing found", "", "scan"); return say("Move closer and try again."); }
    const result = reader.poll(video, canvas, now);
    if (result?.key) return enter(result.key);
    mine.frame = requestAnimationFrame(look);
  };
  mine.frame = requestAnimationFrame(look);
}
$("scan").addEventListener("click", scan);
document.addEventListener("visibilitychange", () => { if (document.hidden && scanning) { stop(); cover("Ready", "", "scan"); } });

const token = location.hash.slice(1);
history.replaceState(null, "", location.pathname);
let problem = "";
try {
  if (token) await enroll(token);
} catch (error) {
  problem = error.code ? error.message : "This browser cannot keep a pass. Open the link in Safari or Chrome, not in a private window.";
  if (!error.code) console.error(error);
}
pass ??= await store("readonly", box => box.get("pass")).catch(() => null);
if (pass) {
  ready();
  cover("Ready", "", "scan");
  say(problem || "Add this page to your home screen to find it quickly.");
} else {
  cover(problem ? "Not connected" : "No pass yet", "", "phone");
  say(problem || "Open the link you were given. It puts your pass on this phone.");
}
