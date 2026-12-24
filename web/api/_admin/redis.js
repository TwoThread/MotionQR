// Storage for the dashboard: plain Redis commands. They go to a Redis on the
// same machine when REDIS_SOCKET names its socket, or to Upstash over REST.
//
// Without either, a small in-memory stand-in runs the same commands. It is for
// local development and tests only: on Vercel the API refuses to work without
// a real store (see config.js), because each instance would have its own data.

import { transaction } from "./socket.js";

const url = () => process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const token = () => process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
export const hasRedis = () => Boolean(process.env.REDIS_SOCKET || (url() && token()));

const PREFIX = "mqa:";

/** Run commands in order as one transaction and return their results. */
export async function run(...commands) {
  const prefixed = commands.map(([name, ...args]) => {
    const count = name === "DEL" || name === "MGET" ? args.length : name === "INFO" ? 0 : 1;
    return [name, ...args.map((arg, i) => (i < count ? PREFIX + arg : String(arg)))];
  });
  if (!hasRedis()) return prefixed.map(memory);
  if (process.env.REDIS_SOCKET) return transaction(process.env.REDIS_SOCKET, prefixed);
  const res = await fetch(`${url()}/multi-exec`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
    body: JSON.stringify(prefixed),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`redis ${res.status}`);
  const results = await res.json();
  if (!Array.isArray(results)) throw new Error("redis transaction failed");
  return results.map(({ result, error }) => {
    if (error) throw new Error(`redis: ${error}`);
    return result;
  });
}

/** Run one command and return its result. */
export const one = async (...command) => (await run(command))[0];

// ---- in-memory stand-in ----

const data = new Map(); // key -> { value, until }

export const clearMemory = () => data.clear();

function entry(key) {
  const found = data.get(key);
  if (found && found.until <= Date.now()) {
    data.delete(key);
    return undefined;
  }
  return found;
}

function container(key, create) {
  let found = entry(key);
  if (!found) data.set(key, (found = { value: create(), until: Infinity }));
  return found.value;
}

const bound = (text, low) => {
  if (text === "-inf") return () => true;
  if (text === "+inf") return () => true;
  const open = text.startsWith("(");
  const n = Number(open ? text.slice(1) : text);
  if (low) return score => (open ? score > n : score >= n);
  return score => (open ? score < n : score <= n);
};

const COMMANDS = {
  GET: key => entry(key)?.value ?? null,
  MGET: (...keys) => keys.map(key => entry(key)?.value ?? null),
  SET(key, value, ...options) {
    if (options.includes("NX") && entry(key)) return null;
    if (options.includes("XX") && !entry(key)) return null;
    const ex = options.indexOf("EX"), px = options.indexOf("PX");
    const ttl = ex >= 0 ? options[ex + 1] * 1000 : px >= 0 ? Number(options[px + 1]) : Infinity;
    data.set(key, { value, until: Date.now() + ttl });
    return "OK";
  },
  GETDEL(key) {
    const value = entry(key)?.value ?? null;
    data.delete(key);
    return value;
  },
  RPUSH: (key, ...items) => container(key, () => []).push(...items),
  LTRIM(key, from, to) {
    const found = entry(key), end = Number(to) + 1;
    if (found) found.value = found.value.slice(Number(from), end || undefined);
    return "OK";
  },
  LRANGE: (key, from, to) => (entry(key)?.value ?? []).slice(Number(from), Number(to) + 1 || undefined),
  DEL: (...keys) => keys.filter(key => entry(key) && data.delete(key)).length,
  INCR(key) {
    const found = entry(key) ?? { value: "0", until: Infinity };
    found.value = String(Number(found.value) + 1);
    data.set(key, found);
    return Number(found.value);
  },
  TTL(key) {
    const found = entry(key);
    if (!found) return -2;
    return found.until === Infinity ? -1 : Math.ceil((found.until - Date.now()) / 1000);
  },
  EXPIRE(key, seconds) {
    const found = entry(key);
    if (!found) return 0;
    found.until = Date.now() + seconds * 1000;
    return 1;
  },
  HGET: (key, field) => entry(key)?.value.get(field) ?? null,
  HSET(key, ...pairs) {
    const hash = container(key, () => new Map());
    for (let i = 0; i < pairs.length; i += 2) hash.set(pairs[i], pairs[i + 1]);
    return pairs.length / 2;
  },
  HDEL: (key, ...fields) => fields.filter(field => entry(key)?.value.delete(field)).length,
  HLEN: key => entry(key)?.value.size ?? 0,
  HVALS: key => [...(entry(key)?.value.values() ?? [])],
  HGETALL: key => [...(entry(key)?.value ?? [])].flat(),
  HINCRBY(key, field, by) {
    const hash = container(key, () => new Map());
    hash.set(field, String(Number(hash.get(field) ?? 0) + Number(by)));
    return Number(hash.get(field));
  },
  ZADD(key, score, member) {
    container(key, () => []).push({ score: Number(score), member });
    return 1;
  },
  ZREMRANGEBYSCORE(key, min, max) {
    const found = entry(key);
    if (!found) return 0;
    const above = bound(min, true), below = bound(max, false);
    const before = found.value.length;
    found.value = found.value.filter(item => !(above(item.score) && below(item.score)));
    return before - found.value.length;
  },
  ZREVRANGEBYSCORE(key, max, min, limit, offset, count) {
    const above = bound(min, true), below = bound(max, false);
    return (entry(key)?.value ?? [])
      .filter(item => above(item.score) && below(item.score))
      .sort((a, b) => b.score - a.score)
      .slice(Number(offset), Number(offset) + Number(count))
      .map(item => item.member);
  },
};

function memory([name, ...args]) {
  if (!COMMANDS[name]) throw new Error(`memory store: no ${name}`);
  return COMMANDS[name](...args);
}
