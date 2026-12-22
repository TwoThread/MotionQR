// The request and response rules shared by /api/admin and /api/access.
//
// Every call is a POST with JSON {op, input}. A page of another site cannot
// send one: it would need this content type, the X-MQ header and our Origin.
import { missingSettings } from "./config.js";
import { Refusal } from "./errors.js";
import { one, run } from "./redis.js";

const MAX_BYTES = 256 * 1024;

async function readJson(req) {
  if (Number(req.headers["content-length"]) > MAX_BYTES) throw new Refusal(413, "too_large");
  try {
    if (req.body !== undefined) return typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BYTES) throw new Refusal(413, "too_large");
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch (error) {
    throw error instanceof Refusal ? error : new Refusal(400, "bad_request");
  }
}

function checkOrigin({ headers }) {
  let host = null;
  try {
    host = new URL(headers.origin).host;
  } catch { /* no usable Origin */ }
  const site = headers["sec-fetch-site"];
  if (!host || host !== headers.host || headers["x-mq"] !== "1" || (site && site !== "same-origin")) {
    throw new Refusal(403, "bad_origin");
  }
  if (!/^application\/json\b/.test(headers["content-type"] ?? "")) throw new Refusal(415, "bad_request");
}

/**
 * The caller's address. Vercel, and our own proxy (BEHIND_PROXY), overwrite
 * x-real-ip, so a caller cannot choose it. Otherwise the header is ignored.
 */
export const addressOf = req =>
  ((process.env.VERCEL || process.env.BEHIND_PROXY) && req.headers["x-real-ip"]) || req.socket?.remoteAddress || "local";

export function cookie(req, name) {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

// "__Host-" makes the browser insist on Secure, on Path=/ and on no Domain.
export function setCookie(res, name, value, maxAge) {
  res.setHeader("Set-Cookie", `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`);
}

/** Count an attempt and refuse when there were more than `limit` in the window. */
export async function limit(key, max, seconds) {
  const [, count, wait] = await run(["SET", `rate:${key}`, 0, "EX", seconds, "NX"], ["INCR", `rate:${key}`], ["TTL", `rate:${key}`]);
  if (count > max) throw new Refusal(429, "rate_limited", { wait: Math.max(1, wait) });
}
export const clearLimit = key => one("DEL", `rate:${key}`);

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(JSON.stringify(body));
}

/** Wrap `answer(context)` with the checks above. */
export const endpoint = answer => async (req, res) => {
  try {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      throw new Refusal(405, "bad_request");
    }
    checkOrigin(req);
    const body = await readJson(req);
    const { op, input = {} } = body ?? {};
    if (typeof op !== "string" || !input || typeof input !== "object" || Array.isArray(input)) throw new Refusal(400, "bad_request");
    const needs = missingSettings();
    if (needs.length) throw new Refusal(503, "not_configured", { needs });
    send(res, 200, { ok: true, data: (await answer({ req, res, op, input, ip: addressOf(req) })) ?? null });
  } catch (error) {
    if (error instanceof Refusal) return send(res, error.status, { error: { code: error.code, ...error.extra } });
    console.error(error);
    send(res, 500, { error: { code: "server_error" } });
  }
};
