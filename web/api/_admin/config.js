// Settings from the environment. The API fails closed: on a deployment without
// a database nothing works, instead of every instance keeping its own data.
import crypto from "node:crypto";
import { hasRedis } from "./redis.js";

const deployed = () => Boolean(process.env.VERCEL) || process.env.NODE_ENV === "production";

/** Names of the settings a deployment still needs. */
export const missingSettings = () => {
  if (!deployed()) return [];
  if (!hasRedis()) return ["Redis"];
  // a Redis on the same machine has no key of its own to derive ours from
  return process.env.REDIS_SOCKET && (process.env.ADMIN_SECRET ?? "").length < 32 ? ["ADMIN_SECRET"] : [];
};

// Encrypts what is stored encrypted. ADMIN_SECRET if set; otherwise the key of
// the database, which is secret, already there and not kept in the database.
const fallback = crypto.randomBytes(32).toString("base64url"); // development only
export const adminSecret = () =>
  process.env.ADMIN_SECRET || process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || fallback;
