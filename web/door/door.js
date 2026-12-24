// The display by a door. It shows a code from the server and learns when it was
// used. The same dots then carry the next code, while the answer to the scan
// stands above them, so the next person can scan right away.
import { mark } from "/admin/js/dots.js";
import { send } from "/admin/js/request.js";
import { draw } from "/space/art.js";
import { patterns } from "/space/format.js";
import { Stream } from "/space/travel.js";

const POLL_MS = 1000, WAIT_MS = 5000, GREET_MS = 2800, RETRY_MS = 3000, CLOSED_MS = 5000;
const $ = id => document.getElementById(id);
const g = $("art").getContext("2d");
const wait = ms => new Promise(done => setTimeout(done, ms));
let shown = null; // { stream, art }
let greeting = null;

// The sign beside the words, and the large one for when there is no code.
const sign = mark("seed", { size: 200, count: 130 }), state = mark("ring", { size: 400, count: 260, colors: "sky" });
let tones; // the colours of the sign: those of the code
$("sign").append(sign.node);
$("state").append(state.node);
const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const tellTime = () => { $("clock").textContent = clock.format(); setTimeout(tellTime, 60000 - Date.now() % 60000 + 50); };
tellTime();

// A slow device gets a smaller picture, once, rather than a jerky one.
const SIZES = [640, 480], SLOW_MS = 12, SAMPLE = 30;
let spent = 0, drawn = -SAMPLE; // the first drawings are slow everywhere

function tick(now) {
  if (shown) {
    const from = performance.now();
    draw(g, shown.stream, shown.art, now / 1000);
    if (drawn >= 0) spent += performance.now() - from;
    if (++drawn === SAMPLE && SIZES.length) {
      if (spent > SLOW_MS * SAMPLE) {
        g.canvas.width = g.canvas.height = SIZES.shift();
        draw(g, shown.stream, shown.art, now / 1000);
        spent = drawn = 0;
      } else SIZES.length = 0;
    }
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

/** The next code: on the dots that are already moving, if there are any. */
function show(code, art) {
  if (shown) shown.stream.change(patterns(code), performance.now() / 1000);
  shown = { stream: shown?.stream ?? new Stream(patterns(code)), art };
}

function greet(text, ok) {
  clearTimeout(greeting);
  $("screen").classList.toggle("greeted", Boolean(text));
  $("screen").classList.toggle("refused", Boolean(text) && !ok);
  $("greeting").textContent = text ?? "";
  sign.to(text ? (ok ? "check" : "close") : "seed", { colors: text ? ["#ffffff"] : tones });
  if (text) greeting = setTimeout(greet, GREET_MS);
}

/** A message instead of the code. Without one, the code is shown. */
let said = null;
function say(text, name = "ring") {
  $("screen").classList.toggle("quiet", Boolean(text));
  if (!text || text === said) return void (said = text);
  said = text;
  $("message").textContent = text;
  state.to(name);
}

const dark = hex => { const n = parseInt(hex.slice(1), 16); return 77 * (n >> 16) + 150 * ((n >> 8) & 255) + 29 * (n & 255) < 128 * 256; };
function dress({ design, name, org }) {
  $("screen").style.setProperty("--back", design.colors.background);
  $("screen").style.setProperty("--text", dark(design.colors.background) ? "#fff" : "#151515");
  $("name").textContent = `${org}, ${name}`;
  $("title").textContent = design.title;
  $("subtitle").textContent = design.subtitle;
  document.title = name;
  const next = [design.colors.start, design.colors.end], ground = dark(design.colors.background);
  if (String(next) !== String(tones)) {
    tones = next;
    if (!$("greeting").textContent) sign.to("seed", { colors: tones });
    state.to(null, { colors: ground ? "sky" : tones });
  }
  return { shape: design.shape, motion: design.motion, speed: design.speed, colors: { [design.shape]: design.colors } };
}

/** Until the code was used, its time is over or the screen was changed in the dashboard. */
async function watch({ code, version }, until) {
  while (performance.now() < until) {
    const asked = performance.now();
    const { state, ok, name } = await send("/api/access", "door.status", { code, version, wait: Math.min(WAIT_MS, until - asked) });
    if (state === "used") return greet(ok ? `Welcome${name ? `, ${name}` : ""}` : "Not allowed", ok);
    if (state === "changed") return;
    await wait(Math.min(until, asked + POLL_MS) - performance.now()); // if the server answered at once
  }
}

async function run() {
  const token = location.hash.slice(1);
  if (token) {
    history.replaceState(null, "", location.pathname); // the link works once; do not leave it on show
    try {
      await send("/api/access", "door.pair", { token });
    } catch (error) {
      if (error.code !== "link_expired") return say("Could not connect. Open the link again.", "warn");
    }
  }
  for (;;) {
    try {
      const asked = performance.now();
      const next = await send("/api/access", "door.code");
      const art = dress(next);
      if (next.closed) {
        shown = null;
        say(next.closed === "lockdown" ? "Entry is closed" : "This entrance is closed", "lock");
        await wait(CLOSED_MS);
        continue;
      }
      show(next.code, art);
      say("");
      await watch(next, asked + 1000 * next.seconds);
    } catch (error) {
      if (!error.code) console.error(error);
      shown = null; // never leave a dead code on the screen
      if (error.code === "not_paired") return say("This display is not connected. Create a link for it in the dashboard, under Screens.", "link");
      say("Reconnecting…");
      await wait(RETRY_MS);
    }
  }
}

$("screen").addEventListener("click", () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.()));
const stayAwake = () => navigator.wakeLock?.request("screen").catch(() => {});
document.addEventListener("visibilitychange", () => { if (!document.hidden) stayAwake(); });
stayAwake();
say("Connecting…");
run();
