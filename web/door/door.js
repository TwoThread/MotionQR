// The display by a door. It shows a code from the server, asks whether it was
// used, shows the answer for a moment and swaps in the next code.
import { icon } from "/admin/js/dom.js";
import { send } from "/admin/js/request.js";
import { draw } from "/space/art.js";
import { patterns } from "/space/format.js";

const POLL_MS = 1000, EARLY_MS = 3000, RESULT_MS = 2200, RETRY_MS = 3000, CLOSED_MS = 5000;
const $ = id => document.getElementById(id);
const g = $("art").getContext("2d");
const wait = ms => new Promise(done => setTimeout(done, ms));
let shown = null; // { code, frames, art }

function tick(now) {
  if (shown) draw(g, shown.frames, shown.art, now / 1000);
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

function say(text, kind = "", mark) {
  $("result").hidden = !text;
  $("screen").classList.toggle("quiet", Boolean(text));
  $("result").className = kind;
  $("result").replaceChildren(...(text ? [mark && icon(mark, 80), text].filter(Boolean) : []));
}

const dark = hex => { const n = parseInt(hex.slice(1), 16); return 77 * (n >> 16) + 150 * ((n >> 8) & 255) + 29 * (n & 255) < 128 * 256; };
function dress({ design, name }) {
  $("screen").style.setProperty("--back", design.colors.background);
  $("screen").style.setProperty("--text", dark(design.colors.background) ? "#fff" : "#151515");
  $("title").textContent = design.title;
  $("subtitle").textContent = design.subtitle;
  document.title = name;
  return { shape: design.shape, motion: design.motion, speed: design.speed, colors: { [design.shape]: design.colors } };
}

/** Until the code was used or is about to expire. True when it was used. */
async function watch(code, until) {
  while (performance.now() < until) {
    await wait(POLL_MS);
    const { state, ok, name } = await send("/api/access", "door.status", { code });
    if (state !== "used") continue;
    shown = null;
    say(ok ? `Welcome${name ? `, ${name}` : ""}` : "Not allowed", ok ? "yes" : "no", ok ? "check" : "close");
    await wait(RESULT_MS);
    return;
  }
}

async function run() {
  const token = location.hash.slice(1);
  if (token) {
    history.replaceState(null, "", location.pathname); // the link works once; do not leave it on show
    try {
      await send("/api/access", "door.pair", { token });
    } catch (error) {
      if (error.code !== "link_expired") return say("Could not connect. Open the link again.", "info", "warn");
    }
  }
  for (;;) {
    try {
      const asked = performance.now();
      const next = await send("/api/access", "door.code");
      const art = dress(next);
      if (next.closed) {
        shown = null;
        say(next.closed === "lockdown" ? "Entry is closed" : "This entrance is closed", "info", "lock");
        await wait(CLOSED_MS);
        continue;
      }
      shown = { frames: patterns(next.code), art };
      say("");
      await watch(next.code, asked + next.expiresIn - EARLY_MS);
    } catch (error) {
      if (!error.code) console.error(error);
      shown = null; // never leave a dead code on the screen
      if (error.code === "not_paired") return say("This display is not connected. Create a link for it in the dashboard, under Screens.", "info", "link");
      say("Reconnecting…", "info", "clock");
      await wait(RETRY_MS);
    }
  }
}

$("screen").addEventListener("click", () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.()));
const stayAwake = () => navigator.wakeLock?.request("screen").catch(() => {});
document.addEventListener("visibilitychange", () => { if (!document.hidden) stayAwake(); });
stayAwake();
say("Connecting…", "info");
run();
