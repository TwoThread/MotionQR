// Single-use entry codes: 64 random bits, shown as a Space cloud.
//
// A code means nothing by itself. The store remembers what it was made for
// until it is used or expires, and taking it out is atomic, so of two scans
// at the same moment only one gets it. Guessing one of 2^64 values within its
// few seconds is hopeless, also because callers are rate limited.
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { get } from "./data.js";
import { one, run } from "./redis.js";

export const CODE_TTL = 20;
export const PREFIX = "SP:";
const CODE = /^[0-9a-f]{16}$/;

export function readCode(payload) {
  const code = typeof payload === "string" && payload.startsWith(PREFIX) ? payload.slice(PREFIX.length) : payload;
  return typeof code === "string" && CODE.test(code) ? code : null;
}

export async function issueCode({ screenId = null, reference = "", ttl = CODE_TTL }) {
  const code = crypto.randomBytes(8).toString("hex");
  const expiresAt = Date.now() + ttl * 1000;
  await one("SET", `code:${code}`, JSON.stringify({ screenId, reference, expiresAt }), "EX", ttl);
  return { code, payload: PREFIX + code, expiresAt, expiresIn: ttl * 1000 };
}

/** Withdraw a code that its screen stops showing early. */
export async function dropCode(code, screenId) {
  const found = JSON.parse((await one("GET", `code:${code}`)) ?? "null");
  if (found && found.screenId === screenId) await one("DEL", `code:${code}`);
}

/** Take a code out of use. { state: "ok" | "already_used" | "unknown", ... } */
export async function claimCode(code) {
  const [found, used] = await run(["GETDEL", `code:${code}`], ["GET", `used:${code}`]);
  if (!found) return { state: used ? "already_used" : "unknown" }; // expired codes are gone, so they read as unknown
  const { screenId, reference } = JSON.parse(found);
  return { state: "ok", reference, screen: screenId ? await get("screens", screenId) : null, screenId };
}

const endings = new EventEmitter().setMaxListeners(0); // codes used through this process

/** Tell whoever shows the code how it ended. */
export async function finishCode(code, result) {
  await one("SET", `used:${code}`, JSON.stringify(result), "EX", 120);
  endings.emit(code);
}
const codeResult = async code => JSON.parse((await one("GET", `used:${code}`)) ?? "null");

/**
 * How a code ended, or null. Waits up to `ms` for it, so that a door learns of
 * a scan at once. On Vercel another process may see the scan: no waiting there.
 */
export async function awaitResult(code, ms) {
  if (!ms || process.env.VERCEL) return codeResult(code);
  let wake, timer;
  const ended = new Promise(done => { wake = done; });
  endings.once(code, wake); // before looking, or a scan in between is missed
  try {
    const result = await codeResult(code);
    if (result) return result;
    timer = setTimeout(wake, ms);
    await ended;
    return await codeResult(code);
  } finally {
    clearTimeout(timer);
    endings.off(code, wake);
  }
}

export async function codeState(code) {
  const [found, used] = await run(["GET", `code:${code}`], ["GET", `used:${code}`]);
  if (used) return { state: "used", ...JSON.parse(used) };
  return { state: found ? "waiting" : "gone" };
}
