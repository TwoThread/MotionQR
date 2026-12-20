// Display page: renders the live motion code and rotates it after each scan.

import qrcode from "../vendor/qrcode.mjs";
import { MotionDecoder } from "./decoder.js";
import { MotionField } from "./field.js";
import { framesToGray, redeem } from "./common.js";

const STEP_HZ = 30; // dot steps per second, independent of the monitor's refresh rate
const POLL_MS = 800;

const $ = (id) => document.getElementById(id);
const canvas = $("field");
const ctx = canvas.getContext("2d");
const size = canvas.width;
const image = ctx.createImageData(size, size);

let field = null;
let current = null; // {token, payload, expiresAt}
let paused = false;
let scans = 0;
let rotating = false;

function flash(text, kind = "info") {
  const el = $("flash");
  el.textContent = text;
  el.className = `flash ${kind}`;
}

async function newToken(reason) {
  if (rotating) return;
  rotating = true;
  try {
    const res = await fetch("/api/token", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    current = await res.json();
    if (field) field.setPayload(current.payload);
    else field = new MotionField(current.payload, { size });
    drawReveal();
    if (reason) flash(reason, "ok");
    else flash("הקוד מוכן לסריקה", "info");
  } catch (err) {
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
    const s = await res.json();
    if (s.used) {
      scans++;
      await newToken(`✓ נסרק! הקוד נוצל והוחלף בחדש (${scans})`);
    }
  } catch {
    /* transient network error: try again next poll */
  }
}

function updateStatus() {
  if (!current) return;
  const left = Math.max(0, Math.ceil((current.expiresAt - Date.now()) / 1000));
  $("status").innerHTML = "";
  const line = (label, value) => {
    const div = document.createElement("div");
    div.append(label, " ");
    const b = document.createElement("b");
    b.textContent = value;
    div.append(b);
    $("status").append(div);
  };
  line("מתחלף בעוד:", `${left} שנ'`);
  line("סריקות מוצלחות:", String(scans));
  const mono = document.createElement("div");
  mono.className = "mono";
  mono.textContent = current.payload;
  $("status").append(mono);
}

function drawReveal() {
  const rc = $("reveal");
  const rctx = rc.getContext("2d");
  const img = rctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const o = i * 4;
    const dark = field.mask[i] === 1;
    img.data[o] = dark ? 255 : 0;
    img.data[o + 1] = dark ? 60 : 0;
    img.data[o + 2] = dark ? 60 : 0;
    img.data[o + 3] = dark ? 255 : 0;
  }
  rctx.putImageData(img, 0, 0);
}

// --- self test: decode straight from this canvas -------------------------
let self = null;
const selfCanvas = document.createElement("canvas");

async function selfStep() {
  const n = self.decoder.n;
  self.decoder.push(framesToGray(canvas, selfCanvas, n, 1));
  if (++self.frames % 4 !== 0) return;
  const res = self.decoder.decode();
  if (!res) return;
  const view = $("selfView").getContext("2d");
  const img = view.createImageData(n, n);
  for (let i = 0; i < n * n; i++) {
    const o = i * 4;
    img.data[o] = img.data[o + 1] = img.data[o + 2] = res.image[i];
    img.data[o + 3] = 255;
  }
  view.putImageData(img, 0, 0);
  if (res.text && !self.busy && res.text === current?.payload) {
    self.busy = true;
    const status = await redeem(res.text);
    if (status !== "ok") flash(`סריקה עצמית: ${status}`, "warn");
    self.decoder.reset();
    setTimeout(() => (self && (self.busy = false)), 1200);
  }
}

$("selftest").addEventListener("click", (e) => {
  const on = e.currentTarget.getAttribute("aria-pressed") !== "true";
  e.currentTarget.setAttribute("aria-pressed", String(on));
  $("selfBox").classList.toggle("hidden", !on);
  self = on ? { decoder: new MotionDecoder(window.jsQR), frames: 0, busy: false } : null;
});

$("pause").addEventListener("click", (e) => {
  paused = !paused;
  e.currentTarget.setAttribute("aria-pressed", String(paused));
  if (self) self.decoder.reset();
});

$("showMask").addEventListener("click", (e) => {
  const on = e.currentTarget.getAttribute("aria-pressed") !== "true";
  e.currentTarget.setAttribute("aria-pressed", String(on));
  $("reveal").classList.toggle("hidden", !on);
});

function drawPhoneQr() {
  const qr = qrcode(0, "M");
  qr.addData(`${location.origin}/scan`);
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

// --- main loop --------------------------------------------------------------
let last = performance.now();
let debt = 0;
function frame(now) {
  debt += ((now - last) / 1000) * STEP_HZ;
  last = now;
  if (debt > 3) debt = 3; // tab was in the background: do not fast-forward
  if (field && !paused) {
    let stepped = false;
    while (debt >= 1) {
      field.step();
      debt -= 1;
      stepped = true;
      if (self) {
        // The self-test sees every step, like a camera synced to the screen.
        // Sampling once per animation frame would skip steps whenever the
        // browser throttles the tab, and large jumps exceed the matcher's
        // search range.
        field.render(image.data);
        ctx.putImageData(image, 0, 0);
        selfStep();
      }
    }
    if (stepped && !self) {
      field.render(image.data);
      ctx.putImageData(image, 0, 0);
    }
  } else {
    debt = 0;
  }
  requestAnimationFrame(frame);
}

drawPhoneQr();
newToken();
setInterval(poll, POLL_MS);
setInterval(updateStatus, 250);
requestAnimationFrame(frame);
