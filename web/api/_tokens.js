// Single-use tokens for the web demo (same rules as motion_qr/tokens.py).
//
// Serverless instances share no memory, so a token carries its own proof:
//   12 bytes = 4-byte expiry (unix seconds) + 4 random bytes + 4-byte HMAC
// encoded as 16 base64url characters. Any instance can check the signature
// and the expiry. The only shared state is "which tokens were redeemed",
// kept in Upstash Redis when it is configured (Vercel's Redis integration
// sets the variables), otherwise in this instance's memory.

import crypto from "node:crypto";

export const TOKEN_PREFIX = "MQ:";
export const TTL_SECONDS = 60;

// Signing key: TOKEN_SECRET if set. Otherwise derive one from the IDs Vercel
// exposes at runtime, so every instance of one deployment agrees without any
// setup (the IDs are not shown to visitors). Outside Vercel, a random key per
// process. Never a constant written in the code.
function signingKey() {
  if (process.env.TOKEN_SECRET) return Buffer.from(process.env.TOKEN_SECRET);
  const { VERCEL_PROJECT_ID, VERCEL_DEPLOYMENT_ID } = process.env;
  if (VERCEL_PROJECT_ID && VERCEL_DEPLOYMENT_ID) {
    return crypto.createHash("sha256").update(`motion-qr|${VERCEL_PROJECT_ID}|${VERCEL_DEPLOYMENT_ID}`).digest();
  }
  return crypto.randomBytes(32);
}
const SECRET = signingKey();
export const SIGNING_KEY_SET = Boolean(process.env.TOKEN_SECRET);

/** Full HMAC-SHA256 of `body` with the server's key. */
export const sign = (body) => crypto.createHmac("sha256", SECRET).update(body).digest();
export const sameBytes = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);

const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

const memoryUsed = new Map(); // token -> expiry (ms)

function mac(body) {
  return crypto.createHmac("sha256", SECRET).update(body).digest().subarray(0, 4);
}

export function issueToken(now = Date.now()) {
  const body = Buffer.alloc(8);
  const expires = Math.floor(now / 1000) + TTL_SECONDS;
  body.writeUInt32BE(expires, 0);
  crypto.randomBytes(4).copy(body, 4);
  const token = Buffer.concat([body, mac(body)]).toString("base64url");
  return { token, payload: TOKEN_PREFIX + token, expiresAt: expires * 1000 };
}

// Short tokens for codes that carry fewer bits (Nova): 8 bytes =
//   2-byte expiry (low 16 bits of unix seconds) + 2 random bytes + 4-byte HMAC
// in 11 base64url characters. The HMAC covers the full 4-byte expiry, which
// the server rebuilds as the value nearest to now with those low bits.
function shortMac(expires, rand) {
  const body = Buffer.alloc(7);
  body.write("S", 0);
  body.writeUInt32BE(expires, 1);
  rand.copy(body, 5);
  return mac(body);
}

export function issueShortToken(now = Date.now()) {
  const expires = Math.floor(now / 1000) + TTL_SECONDS;
  const raw = Buffer.alloc(8);
  raw.writeUInt16BE(expires & 0xffff, 0);
  crypto.randomBytes(2).copy(raw, 2);
  shortMac(expires, raw.subarray(2, 4)).copy(raw, 4);
  const token = raw.toString("base64url");
  return { token, payload: TOKEN_PREFIX + token, expiresAt: expires * 1000 };
}

// Nova tokens: 6 bytes = 16-bit expiry + 1 random byte + 3-byte HMAC over the
// full expiry, in 8 base64url characters. Fewer bits let the animated code
// finish a pass faster. A 24-bit MAC on a 60-second, single-use token is
// plenty for this demo.
function novaMac(expires, rand) {
  const body = Buffer.alloc(6);
  body.write("N", 0);
  body.writeUInt32BE(expires, 1);
  body[5] = rand;
  return mac(body).subarray(0, 3);
}

export function issueNovaToken(now = Date.now()) {
  const expires = Math.floor(now / 1000) + TTL_SECONDS;
  const raw = Buffer.alloc(6);
  raw.writeUInt16BE(expires & 0xffff, 0);
  raw[2] = crypto.randomBytes(1)[0];
  novaMac(expires, raw[2]).copy(raw, 3);
  const token = raw.toString("base64url");
  return { token, payload: TOKEN_PREFIX + token, expiresAt: expires * 1000 };
}

function fullExpiry(low16, now) {
  const nowS = Math.floor(now / 1000);
  let expires = (nowS & ~0xffff) | low16;
  if (expires - nowS > 0x8000) expires -= 0x10000;
  else if (nowS - expires > 0x8000) expires += 0x10000;
  return expires >>> 0;
}

function verifyNova(token, now) {
  const raw = Buffer.from(token, "base64url");
  if (raw.length !== 6) return "unknown";
  const expires = fullExpiry(raw.readUInt16BE(0), now);
  if (!crypto.timingSafeEqual(raw.subarray(3), novaMac(expires, raw[2]))) return "unknown";
  if (expires * 1000 <= now) return "expired";
  return "ok";
}

function verifyShort(token, now) {
  const raw = Buffer.from(token, "base64url");
  if (raw.length !== 8) return "unknown";
  const nowS = Math.floor(now / 1000);
  let expires = (nowS & ~0xffff) | raw.readUInt16BE(0);
  if (expires - nowS > 0x8000) expires -= 0x10000;
  else if (nowS - expires > 0x8000) expires += 0x10000;
  if (!crypto.timingSafeEqual(raw.subarray(4), shortMac(expires >>> 0, raw.subarray(2, 4)))) return "unknown";
  if (expires * 1000 <= now) return "expired";
  return "ok";
}

/** Check signature and expiry. Returns "ok", "expired" or "unknown". */
export function verifyToken(token, now = Date.now()) {
  if (typeof token === "string" && /^[A-Za-z0-9_-]{8}$/.test(token)) return verifyNova(token, now);
  if (typeof token === "string" && /^[A-Za-z0-9_-]{11}$/.test(token)) return verifyShort(token, now);
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{16}$/.test(token)) return "unknown";
  const raw = Buffer.from(token, "base64url");
  if (raw.length !== 12) return "unknown";
  const body = raw.subarray(0, 8);
  if (!crypto.timingSafeEqual(raw.subarray(8), mac(body))) return "unknown";
  if (body.readUInt32BE(0) * 1000 <= now) return "expired";
  return "ok";
}

export function parsePayload(payload) {
  return typeof payload === "string" && payload.startsWith(TOKEN_PREFIX)
    ? payload.slice(TOKEN_PREFIX.length)
    : null;
}

async function redis(command) {
  const res = await fetch(REDIS_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${REDIS_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  if (!res.ok) throw new Error(`redis ${res.status}`);
  return (await res.json()).result;
}

function sweepMemory(now) {
  for (const [t, exp] of memoryUsed) if (exp <= now) memoryUsed.delete(t);
}

/** Atomically mark a token used. Returns true if this call was the first. */
export async function markUsed(token, now = Date.now()) {
  const keep = TTL_SECONDS * 2;
  if (REDIS_URL && REDIS_TOKEN) {
    return (await redis(["SET", `mq:used:${token}`, "1", "NX", "EX", String(keep)])) === "OK";
  }
  sweepMemory(now);
  if (memoryUsed.has(token)) return false;
  memoryUsed.set(token, now + keep * 1000);
  return true;
}

export async function isUsed(token, now = Date.now()) {
  if (REDIS_URL && REDIS_TOKEN) return (await redis(["EXISTS", `mq:used:${token}`])) === 1;
  sweepMemory(now);
  return memoryUsed.has(token);
}

/** Redeem a scanned payload: "ok", "already_used", "expired" or "unknown". */
export async function redeem(payload) {
  const token = parsePayload(payload) ?? payload;
  const state = verifyToken(token);
  if (state !== "ok") {
    // A used token that later expired should still read as used.
    if (state === "expired" && (await isUsed(token))) return "already_used";
    return state;
  }
  return (await markUsed(token)) ? "ok" : "already_used";
}

export const storage = () => (REDIS_URL && REDIS_TOKEN ? "redis" : "memory");
