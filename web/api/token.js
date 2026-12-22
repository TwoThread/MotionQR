// Token API, one function so that the in-memory fallback is shared.
//
//   GET  /api/token                 -> new token {token, payload, expiresAt}
//   GET  /api/token?format=short    -> 8-byte token
//   GET  /api/token?format=nova     -> 6-byte token for Nova codes
//   GET  /api/token?format=space    -> signed 8-byte code for Space; needs
//                                      "Authorization: Bearer <SCREEN_KEY>" when that is set
//   GET  /api/token?status=<token>  -> {used, valid} (the display polls this)
//   POST /api/token {payload}       -> {status: ok|already_used|expired|unknown}

import { isUsed, issueNovaToken, issueShortToken, issueToken, redeem, storage, verifyToken } from "./_tokens.js";
import { SPACE_PREFIX, issueSpaceCode, mayIssue, missingSetup, redeemSpaceCode, verifySpaceCode } from "./_space.js";

async function readJson(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") return JSON.parse(req.body || "{}");
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 4096) throw new Error("body too large");
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString() || "{}");
}

function send(res, code, obj) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(obj));
}

export default async function handler(req, res) {
  try {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET") {
      const status = url.searchParams.get("status");
      if (status) {
        const valid = status.startsWith(SPACE_PREFIX) ? verifySpaceCode(status) : verifyToken(status);
        return send(res, 200, { used: await isUsed(status), valid, storage: storage() });
      }
      const format = url.searchParams.get("format");
      if (format === "space") {
        if (!mayIssue(req.headers?.authorization)) return send(res, 401, { error: "screen key required" });
        const missing = missingSetup();
        if (missing.length) console.warn(`Space codes run in demo mode, not configured: ${missing.join(", ")}`);
        return send(res, 200, { ...issueSpaceCode(), demo: missing.length > 0 });
      }
      const issued = format === "nova" ? issueNovaToken() : format === "short" ? issueShortToken() : issueToken();
      return send(res, 200, { ...issued, storage: storage() });
    }
    if (req.method === "POST") {
      let body;
      try {
        body = await readJson(req);
      } catch {
        return send(res, 400, { error: "bad json" });
      }
      const payload = body.payload ?? body.token;
      if (typeof payload !== "string" || payload.length > 64) return send(res, 400, { error: "payload required" });
      return send(res, 200, { status: await (payload.startsWith(SPACE_PREFIX) ? redeemSpaceCode(payload) : redeem(payload)) });
    }
    res.setHeader("Allow", "GET, POST");
    return send(res, 405, { error: "method not allowed" });
  } catch (err) {
    console.error(err);
    return send(res, 500, { error: "server error" });
  }
}
