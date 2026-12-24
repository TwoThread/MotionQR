// The pass on a person's phone. Its private key is made here, cannot be
// exported from this browser, and signs every scanned code.
import { mark } from "/admin/js/dots.js";
import { REASONS } from "/admin/js/reasons.js";
import { send } from "/admin/js/request.js";
import { SpaceCamera } from "/space/camera.js";

const $ = id => document.getElementById(id);
const SCAN_MS = 60000, ANSWER_MS = 8000, LAST = "mq-last-entry";
let pass = null, scanning = null, answered = null;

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

const sign = mark("seed", { size: 400, count: 230, colors: "sky" });
$("sign").append(sign.node);
/** What the page says: a picture of dots, a title and a line below it. `kind`: "", "looking", "yes" or "no". */
function tell(name, title, text = "", kind = "") {
  clearTimeout(answered);
  document.body.className = kind;
  document.querySelector("meta[name=theme-color]").content = { yes: "#14693a", no: "#a81f2c" }[kind] ?? "#0f0c1d";
  sign.to(name, { colors: ["yes", "no"].includes(kind) ? ["#ffffff"] : "sky" });
  $("title").textContent = title;
  $("notice").textContent = text;
}

// The last entry is kept on this phone only, as a reminder.
function lastEntry() {
  try {
    const { screen, at } = JSON.parse(localStorage.getItem(LAST)), same = new Date(at).toDateString() === new Date().toDateString();
    return `Last entry: ${screen}, ${same ? "today" : new Date(at).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })} at ${new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
  } catch {
    return "";
  }
}
const idle = text => tell("seed", "Ready", text || lastEntry() || "Add this page to your bookmarks to find it quickly.");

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
  tell("ring", "Checking…");
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pass.privateKey, new TextEncoder().encode(`mq-enter:${pass.deviceId}:${code}`)));
  const text = btoa(String.fromCharCode(...signature)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  try {
    const { ok, reason, screen } = await send("/api/access", "pass.enter", { deviceId: pass.deviceId, code, signature: text });
    if (ok) localStorage.setItem(LAST, JSON.stringify({ screen, at: Date.now() }));
    tell(ok ? "check" : "close", ok ? "Welcome" : "Not allowed", ok ? screen : `${REASONS[reason] ?? "Not allowed"}. ${["already_used", "unknown"].includes(reason) ? "Scan again." : "Ask at the desk if this is a mistake."}`, ok ? "yes" : "no");
    answered = setTimeout(idle, ANSWER_MS); // an old answer must not pass for a new one
    navigator.vibrate?.(ok ? 80 : [60, 60, 60]);
  } catch (error) {
    tell("warn", "Not checked", error.code === "unknown_device" ? "This pass was replaced or removed. Ask for a new link." : error.message, "no");
  }
}

async function scan() {
  if (scanning) { stop(); return idle(); }
  const mine = (scanning = { frame: 0 }), video = $("video");
  $("scan").textContent = "Stop";
  tell("ring", "Starting the camera…");
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
    if (scanning !== mine) return stream.getTracks().forEach(track => track.stop());
    video.srcObject = stream;
    await video.play();
  } catch {
    if (scanning !== mine) return;
    stop();
    return tell("warn", "No camera", "Allow this page to use the camera, then try again.");
  }
  if (scanning !== mine) return;
  tell("halo", "Point at the code", "Keep all of it inside the ring.", "looking");
  const reader = new SpaceCamera(), canvas = document.createElement("canvas"), started = performance.now();
  const look = now => {
    if (scanning !== mine) return;
    if (now - started > SCAN_MS) { stop(); return tell("scan", "Nothing found", "Move closer and try again."); }
    const result = reader.poll(video, canvas, now);
    if (result?.key) return enter(result.key);
    mine.frame = requestAnimationFrame(look);
  };
  mine.frame = requestAnimationFrame(look);
}
$("scan").addEventListener("click", scan);
document.addEventListener("visibilitychange", () => { if (document.hidden && scanning) { stop(); idle(); } });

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
  idle(problem);
  // Straight to the camera, for those who allowed it before.
  const allowed = await navigator.permissions?.query({ name: "camera" }).catch(() => null);
  if (!token && !scanning && allowed?.state === "granted" && !document.hidden) scan();
} else {
  // An iPhone gives an app on the home screen a storage of its own.
  const apart = !problem && navigator.standalone;
  tell(problem ? "warn" : "phone", problem ? "Not connected" : "No pass here", problem || (apart ? "Your pass is in Safari. Open it there, from the page where you first got it." : "Open the link you were given. It puts your pass on this phone."));
}
