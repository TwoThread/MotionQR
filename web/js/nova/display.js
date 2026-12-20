// Nova display: draws the particle cloud and swaps in a fresh single-use
// token after every successful scan (or when it expires). ?theme=dark shows
// the cloud on black.

import qrcode from "../../vendor/qrcode.mjs";
import { NovaCloud } from "./cloud.js";

const POLL_MS = 800;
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

async function newToken(reason) {
  if (rotating) return;
  rotating = true;
  try {
    const res = await fetch("/api/token?format=nova", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    current = await res.json();
    cloud.setToken(current.token, clock);
    flash(reason || "הקוד מוכן לסריקה", reason ? "ok" : "info");
  } catch {
    flash("לא הצלחתי לקבל קוד מהשרת, מנסה שוב…", "bad");
    setTimeout(() => newToken(reason), 2000);
  } finally {
    rotating = false;
  }
}

async function poll() {
  if (!current || rotating) return;
  if (Date.now() >= current.expiresAt - 500) return newToken();
  try {
    const res = await fetch(`/api/token?status=${encodeURIComponent(current.token)}`, { cache: "no-store" });
    if ((await res.json()).used) {
      scans++;
      await newToken(`✓ נסרק! הקוד נוצל והוחלף בחדש (${scans})`);
    }
  } catch {
    /* try again on the next poll */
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
