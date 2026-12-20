// Nova display: draws the animated code and swaps in a fresh single-use
// token after every successful scan (or when it expires).

import qrcode from "../../vendor/qrcode.mjs";
import { NovaBlob } from "./blob.js";

const POLL_MS = 800;
const $ = (id) => document.getElementById(id);
const canvas = $("blob");
const ctx = canvas.getContext("2d");
const glow = document.createElement("canvas");
glow.width = glow.height = canvas.width / 4;
const blob = new NovaBlob({ size: canvas.width });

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
    const res = await fetch("/api/token?format=short", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    current = await res.json();
    blob.setToken(current.token);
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
  blob.frame(clock);
  blob.draw(ctx, glow);
  requestAnimationFrame(tick);
}

$("pause").addEventListener("click", () => {
  paused = !paused;
  $("pause").setAttribute("aria-pressed", String(paused));
  $("pause").textContent = paused ? "המשך" : "השהיה";
});

// Test hook: render a given token at a given time without the API.
window.novaPreview = (token, t) => {
  blob.setToken(token);
  blob.frame(t);
  blob.draw(ctx, glow);
};

function drawPhoneQr() {
  const qr = qrcode(0, "M");
  qr.addData(`${location.origin}/nova-scan`);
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

if (!new URLSearchParams(location.search).has("offline")) {
  newToken();
  setInterval(poll, POLL_MS);
  setInterval(status, 500);
  requestAnimationFrame(tick);
}
