// Nova display: draws the particle cloud and swaps in a fresh single-use
// token after every successful scan (or when it expires). ?theme=dark shows
// the cloud on black.

import qrcode from "../../vendor/qrcode.mjs";
import { NovaCloud } from "./cloud.js";

const POLL_MS = 300;
const NEXT_FRESH_MS = 25000; // a prefetched token must have this long to live
const $ = (id) => document.getElementById(id);
const canvas = $("cloud");
const ctx = canvas.getContext("2d");
const params = new URLSearchParams(location.search);
const theme = params.get("theme") === "dark" ? "dark" : "light";
document.documentElement.classList.toggle("dark", theme === "dark");
const cloud = new NovaCloud({ size: canvas.width, theme });

let current = null;
let scans = 0;
let rotating = false;
let paused = false;
let clock = 0;
let last = performance.now();

function flash(text, kind = "info") {
  $("flash").textContent = text;
  $("flash").className = `flash ${kind}`;
}

// The next token is fetched ahead of time, so after a scan the new cloud
// starts fading in at once instead of after a round trip to the server.
let next = null;

async function fetchToken() {
  const res = await fetch("/api/token?format=nova", { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function prefetch() {
  try {
    next = await fetchToken();
  } catch {
    next = null;
  }
}

async function newToken(reason) {
  if (rotating) return;
  rotating = true;
  try {
    const ready = next && next.expiresAt - Date.now() > NEXT_FRESH_MS ? next : null;
    next = null;
    current = ready ?? (await fetchToken());
    cloud.setToken(current.token, clock);
    flash(reason || "הקוד מוכן לסריקה", reason ? "ok" : "info");
    prefetch();
  } catch {
    flash("לא הצלחתי לקבל קוד מהשרת, מנסה שוב…", "bad");
    setTimeout(() => newToken(reason), 2000);
  } finally {
    rotating = false;
  }
}

let polling = false;
async function poll() {
  if (!current || rotating || polling) return;
  if (Date.now() >= current.expiresAt - 500) return newToken();
  polling = true;
  try {
    const token = current.token;
    const res = await fetch(`/api/token?status=${encodeURIComponent(token)}`, { cache: "no-store" });
    if ((await res.json()).used && current.token === token) {
      scans++;
      await newToken(`✓ נסרק! הקוד נוצל והוחלף בחדש (${scans})`);
    }
  } catch {
    /* try again on the next poll */
  } finally {
    polling = false;
  }
}

function status() {
  if (!current) return;
  $("seconds").textContent = `${Math.max(0, Math.ceil((current.expiresAt - Date.now()) / 1000))} שנ׳`;
  $("count").textContent = String(scans);
}

function tick(now) {
  if (!paused) clock += now - last;
  last = now;
  cloud.frame(clock);
  cloud.draw(ctx);
  requestAnimationFrame(tick);
}

// Light (default) or dark: the cloud is built for one background, so switch
// by reloading with the other theme (the server hands out a fresh token).
$("theme").textContent = theme === "dark" ? "מצב בהיר" : "מצב כהה";
$("theme").addEventListener("click", () => {
  const next = new URLSearchParams(location.search);
  if (theme === "dark") next.delete("theme");
  else next.set("theme", "dark");
  const q = next.toString();
  location.search = q ? `?${q}` : "";
});

$("pause").addEventListener("click", () => {
  paused = !paused;
  $("pause").setAttribute("aria-pressed", String(paused));
  $("pause").textContent = paused ? "המשך" : "השהיה";
});

// Test hook: render a given token at a given time without the API (`at`:
// when it replaced the previous token, for the melt from one to the next).
window.novaPreview = (token, t, at) => {
  cloud.setToken(token, at);
  cloud.frame(t);
  cloud.draw(ctx);
};

function drawPhoneQr() {
  const qr = qrcode(0, "M");
  qr.addData(`${location.origin}/nova-scan${params.has("diag") ? "?diag=1" : ""}`);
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

if (!params.has("offline")) {
  newToken();
  setInterval(poll, POLL_MS);
  setInterval(status, 500);
  requestAnimationFrame(tick);
}
