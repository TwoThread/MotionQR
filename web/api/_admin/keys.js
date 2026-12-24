// API keys for other servers: "Authorization: Bearer mqk_<id>_<secret>".
//
// Keys belong on a server, never in an app or a web page, so the API sends no
// CORS headers and browsers of other sites cannot use it.
import { missingSettings } from "./config.js";
import { same, sha256 } from "./crypto.js";
import { get } from "./data.js";
import { Refusal } from "./errors.js";
import { addressOf, limit, networkOf } from "./http.js";
import { one } from "./redis.js";
import { withinNetworks } from "./validate.js";

export const SCOPES = ["codes.create", "codes.verify", "screens.read", "people.read", "people.write", "entries.read"];
const KEY = /^Bearer mqk_([A-Za-z0-9_-]{12})_([A-Za-z0-9_-]{43})$/;
const MAX_BYTES = 64 * 1024;

async function authenticate(req, scope, ip) {
  const [, id, secret] = KEY.exec(req.headers.authorization ?? "") ?? [];
  const key = id && (await get("keys", id));
  if (!key || !same(sha256(secret), key.hash) || key.expiresAt < Date.now()) {
    await limit(`key-ip:${networkOf(ip)}`, 30, 300);
    throw new Refusal(401, "bad_key");
  }
  await limit(`key:${id}`, 1200, 60);
  if (key.networks?.length && !withinNetworks(ip, key.networks)) throw new Refusal(403, "address_not_allowed");
  if (!key.scopes.includes(scope)) throw new Refusal(403, "missing_scope", { scope });
  await one("SET", `key-used:${id}`, Date.now());
  return { id: `key:${id}`, name: `API: ${key.name}` };
}

async function readJson(req) {
  if (Number(req.headers["content-length"]) > MAX_BYTES) throw new Refusal(413, "too_large");
  let body;
  try {
    if (req.body !== undefined) body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    else {
      const chunks = []; // joined before decoding: a letter can be split between two
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BYTES) throw new Refusal(413, "too_large");
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks).toString());
    }
  } catch (error) {
    throw error instanceof Refusal ? error : new Refusal(400, "bad_json");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Refusal(400, "bad_json");
  return body;
}

/** routes: { GET: [scope, work], POST: [scope, work] } */
export const rest = routes => async (req, res) => {
  let status = 200, result;
  try {
    const route = Object.hasOwn(routes, req.method) && routes[req.method];
    if (!route) {
      res.setHeader("Allow", Object.keys(routes).join(", "));
      throw new Refusal(405, "method_not_allowed");
    }
    const needs = missingSettings();
    if (needs.length) throw new Refusal(503, "not_configured");
    const [scope, work] = route, ip = addressOf(req);
    const actor = await authenticate(req, scope, ip);
    const query = Object.fromEntries(new URL(req.url, "http://localhost").searchParams);
    result = await work({ actor, ip, query, input: req.method === "POST" ? await readJson(req) : {} });
  } catch (error) {
    if (!(error instanceof Refusal)) console.error(error);
    const known = error instanceof Refusal ? error : new Refusal(500, "server_error");
    status = known.status;
    result = { error: { code: known.code, ...known.extra } };
    if (known.extra.wait) res.setHeader("Retry-After", known.extra.wait);
  }
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(JSON.stringify(result));
};
