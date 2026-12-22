// Signed, single-use codes for Space.
//
// A Space code holds 8 bytes, sent as 16 hex digits with the prefix "SP:":
//   10 bits  expiry (unix seconds, modulo 1024)
//   14 bits  random, so codes issued in the same second differ
//   40 bits  HMAC-SHA256 over the format, the full expiry and the random bits
// Only the server holds the key, so nobody else can make a code it accepts.
// The full expiry is rebuilt as the time nearest to now with those low bits;
// an old code that comes round again fails the signature.

import crypto from "node:crypto";
import { isUsed, markUsed, sign, sameBytes, SIGNING_KEY_SET, storage } from "./_tokens.js";

export const SPACE_PREFIX = "SP:";
export const SPACE_TTL_SECONDS = 20;
const CODE = /^SP:[0-9a-f]{16}$/; // one spelling per code, or it could be used twice
const SPAN = 1024;

function signature(expires, random) {
  const body = Buffer.alloc(12);
  body.write("SPACE1", 0);
  body.writeUInt32BE(expires, 6);
  body.writeUInt16BE(random, 10);
  return sign(body).subarray(0, 5);
}

/**
 * May this caller put codes on a screen? When SCREEN_KEY is set only a
 * caller that sends it may; without it anyone can ask for a genuine code.
 */
export function mayIssue(authorization) {
  const key = process.env.SCREEN_KEY;
  if (!key) return true;
  const digest = text => crypto.createHash("sha256").update(text).digest();
  return crypto.timingSafeEqual(digest(String(authorization ?? "")), digest(`Bearer ${key}`));
}

/** What still has to be configured before codes protect anything real. */
export function missingSetup() {
  return [
    !SIGNING_KEY_SET && "TOKEN_SECRET",
    !process.env.SCREEN_KEY && "SCREEN_KEY",
    storage() !== "redis" && "Redis",
  ].filter(Boolean);
}

export function issueSpaceCode(now = Date.now()) {
  const expires = Math.floor(now / 1000) + SPACE_TTL_SECONDS;
  const random = crypto.randomInt(1 << 14);
  const raw = Buffer.alloc(8);
  raw.writeUIntBE((expires % SPAN) * (1 << 14) + random, 0, 3);
  signature(expires, random).copy(raw, 3);
  const token = raw.toString("hex");
  return { token, payload: SPACE_PREFIX + token, expiresIn: expires * 1000 - now };
}

/** Check signature and expiry of a payload: "ok", "expired" or "unknown". */
export function verifySpaceCode(payload, now = Date.now()) {
  if (typeof payload !== "string" || !CODE.test(payload)) return "unknown";
  const raw = Buffer.from(payload.slice(SPACE_PREFIX.length), "hex");
  const head = raw.readUIntBE(0, 3), random = head & 0x3fff;
  const seconds = Math.floor(now / 1000);
  const ahead = (((head >>> 14) - seconds) % SPAN + SPAN + SPAN / 2) % SPAN - SPAN / 2;
  const expires = seconds + ahead;
  if (!sameBytes(raw.subarray(3), signature(expires, random))) return "unknown";
  return expires * 1000 <= now ? "expired" : "ok";
}

/** Accept a code once: "ok", "already_used", "expired" or "unknown". */
export async function redeemSpaceCode(payload, now = Date.now()) {
  const state = verifySpaceCode(payload, now);
  if (state === "unknown") return state;
  if (state === "expired") return (await isUsed(payload, now)) ? "already_used" : state;
  return (await markUsed(payload, now)) ? "ok" : "already_used";
}
