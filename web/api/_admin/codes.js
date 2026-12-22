// Single-use entry codes: 64 random bits, shown as a Space cloud.
//
// A code means nothing by itself. The store remembers what it was made for
// until it is used or expires, and taking it out is atomic, so of two scans
// at the same moment only one gets it. Guessing one of 2^64 values within its
// few seconds is hopeless, also because callers are rate limited.
import crypto from "node:crypto";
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

/** Take a code out of use. { state: "ok" | "already_used" | "unknown", ... } */
export async function claimCode(code) {
  const [found, used] = await run(["GETDEL", `code:${code}`], ["GET", `used:${code}`]);
  if (!found) return { state: used ? "already_used" : "unknown" }; // expired codes are gone, so they read as unknown
  const { screenId, reference } = JSON.parse(found);
  return { state: "ok", reference, screen: screenId ? await get("screens", screenId) : null, screenId };
}

/** Tell whoever shows the code how it ended. */
export const finishCode = (code, result) => one("SET", `used:${code}`, JSON.stringify(result), "EX", 120);
export const codeResult = async code => JSON.parse((await one("GET", `used:${code}`)) ?? "null");

export async function codeState(code) {
  const [found, used] = await run(["GET", `code:${code}`], ["GET", `used:${code}`]);
  if (used) return { state: "used", ...JSON.parse(used) };
  return { state: found ? "waiting" : "gone" };
}
