// Nova display: draws the particle cloud and swaps in a fresh single-use
// token after every successful scan (or when it expires). ?theme=dark shows
// the cloud on black.

import qrcode from "../../vendor/qrcode.mjs";
import { NovaCloud } from "./cloud.js";
import { drawFlow } from "../orbit/flow-art.js";
import { driftPhases } from "../orbit/drift-format.js";
import { verificationId } from "../orbit/verification.js";

const POLL_MS = 300;
const NEXT_FRESH_MS = 25000; // a prefetched token must have this long to live
const $ = (id) => document.getElementById(id);
const canvas = $("cloud");
const ctx = canvas.getContext("2d");
const params = new URLSearchParams(location.search);
const standalone = !$("verification");
let theme = params.get("theme") === "dark" ? "dark" : "light";
if (standalone) document.documentElement.classList.toggle("dark", theme === "dark");
// The standalone Nova page keeps its round cloud for existing users.
// Verify carries the very same type of server token in Orbit's motion format.
let cloud = standalone ? new NovaCloud({ size: canvas.width, theme }) : null;
let patterns;
const design = { shape: "Cloud", motion: "Orbit" };

let current = null;
let scans = 0;
let rotating = false;
let paused = false;
let clock = 0;
let last = performance.now();
let active = false;
let pollTimer, statusTimer, retryTimer, animation;
let requests;
const pause = standalone ? $("pause") : $("verifyPause");

function flash(text, kind = "info") {
  if (!standalone) {
    $("notice").textContent = text;
    $("notice").toggleAttribute("data-error", kind === "bad");
    return;
  }
  $("flash").textContent = text;
  $("flash").className = `flash ${kind}`;
}

// The next token is fetched ahead of time, so after a scan the new cloud
// starts fading in at once instead of after a round trip to the server.
let next = null;

async function fetchToken(signal) {
  const res = await fetch("/api/token?format=nova", { cache: "no-store", signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function prefetch(signal) {
  try {
    const token = await fetchToken(signal);
    if (!signal.aborted) next = token;
  } catch {
    if (!signal.aborted) next = null;
  }
}

async function newToken(reason) {
  if (!active || rotating) return;
  const { signal } = requests;
  rotating = true;
  try {
    const ready = next && next.expiresAt - Date.now() > NEXT_FRESH_MS ? next : null;
    next = null;
    const issued = ready ?? (await fetchToken(signal));
    if (signal.aborted) return;
    current = issued;
    if (standalone) cloud.setToken(current.token, clock);
    else patterns = driftPhases(verificationId(current.token));
    status();
    flash(reason || (standalone ? "הקוד מוכן לסריקה" : "Ready to scan"), reason ? "ok" : "info");
    prefetch(signal);
  } catch {
    if (signal.aborted) return;
    current = null;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    $("seconds").textContent = "…";
    flash(standalone ? "לא הצלחתי לקבל קוד מהשרת, מנסה שוב…" : "Connection lost. Retrying…", "bad");
    retryTimer = setTimeout(() => newToken(reason), 2000);
  } finally {
    if (!signal.aborted) rotating = false;
  }
}

let polling = false;
async function poll() {
  if (!active || !current || rotating || polling) return;
  const { signal } = requests;
  if (Date.now() >= current.expiresAt - 500) return newToken();
  polling = true;
  try {
    const token = current.token;
    const res = await fetch(`/api/token?status=${encodeURIComponent(token)}`, { cache: "no-store", signal });
    if ((await res.json()).used && !signal.aborted && current?.token === token) {
      scans++;
      await newToken(standalone ? `✓ נסרק! הקוד נוצל והוחלף בחדש (${scans})` : "Scan verified · New code ready");
    }
  } catch {
    /* try again on the next poll */
  } finally {
    if (!signal.aborted) polling = false;
  }
}

function status() {
  if (!current) return;
  $("seconds").textContent = `${Math.max(0, Math.ceil((current.expiresAt - Date.now()) / 1000))}${standalone ? " שנ׳" : "s left"}`;
  $("count").textContent = String(scans);
}

function tick(now) {
  if (!paused) clock += now - last;
  last = now;
  if (current) {
    if (standalone) {
      cloud.frame(clock);
      cloud.draw(ctx);
    } else {
      drawFlow(ctx, design, patterns, clock / 1000, clock / 1000);
    }
  }
  animation = requestAnimationFrame(tick);
}

function labels() {
  if (standalone) $("theme").textContent = theme === "dark" ? "מצב בהיר" : "מצב כהה";
  pause.setAttribute("aria-pressed", String(paused));
  pause.textContent = paused ? (standalone ? "המשך" : "Play") : (standalone ? "השהיה" : "Pause");
}

if (standalone) $("theme").addEventListener("click", () => {
  theme = theme === "dark" ? "light" : "dark";
  cloud = new NovaCloud({ size: canvas.width, theme });
  if (current) cloud.setToken(current.token);
  document.documentElement.classList.toggle("dark", theme === "dark");
  labels();
});

pause.addEventListener("click", () => {
  paused = !paused;
  labels();
});
labels();

// Test hook: render a given token at a given time without the API (`at`:
// when it replaced the previous token, for the melt from one to the next).
if (standalone) window.novaPreview = (token, t, at) => {
  cloud.setToken(token, at);
  cloud.frame(t);
  cloud.draw(ctx);
};

function drawPhoneQr() {
  const qr = qrcode(0, "M");
  qr.addData(`${location.origin}/orbit#scan`);
  qr.make();
  const n = qr.getModuleCount();
  const c = $("phoneQr");
  const g = c.getContext("2d");
  const cell = Math.floor(c.width / (n + 4));
  const off = Math.floor((c.width - cell * n) / 2);
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "#000";
  for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (qr.isDark(r, k)) g.fillRect(off + k * cell, off + r * cell, cell, cell);
}
drawPhoneQr();

export function showVerification() {
  if (active || (standalone && params.has("offline"))) return;
  active = true;
  requests = new AbortController();
  last = performance.now();
  newToken();
  pollTimer = setInterval(poll, POLL_MS);
  statusTimer = setInterval(status, 500);
  animation = requestAnimationFrame(tick);
}

export function hideVerification() {
  if (!active) return;
  active = false;
  requests.abort();
  clearInterval(pollTimer);
  clearInterval(statusTimer);
  clearTimeout(retryTimer);
  cancelAnimationFrame(animation);
  rotating = polling = paused = false;
  current = next = patterns = null;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  $("seconds").textContent = "Preparing…";
  labels();
}

if (standalone) showVerification();
