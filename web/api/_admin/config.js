// Settings from the environment. The API fails closed: on a deployment where
// one of them is missing nothing works, instead of working insecurely.
import crypto from "node:crypto";
import { hasRedis } from "./redis.js";

const deployed = () => Boolean(process.env.VERCEL) || process.env.NODE_ENV === "production";
const strong = value => typeof value === "string" && value.length >= 32;

/** Names of the settings a deployment still needs. */
export function missingSettings() {
  if (!deployed()) return [];
  return [
    !hasRedis() && "Redis",
    !strong(process.env.ADMIN_SECRET) && "ADMIN_SECRET",
    !strong(process.env.ADMIN_SETUP_KEY) && "ADMIN_SETUP_KEY",
  ].filter(Boolean);
}

const fallback = crypto.randomBytes(32).toString("base64url"); // development only
export const adminSecret = () => process.env.ADMIN_SECRET || fallback;
export const setupKey = () => process.env.ADMIN_SETUP_KEY || fallback;
