// Records and logs on top of the store.
import { newId } from "./crypto.js";
import { Refusal, conflict, missing } from "./errors.js";
import { one, run } from "./redis.js";
import { addDays, local } from "./time.js";

export const DEFAULT_SETTINGS = { org: "Motion QR", zone: "Asia/Jerusalem", requireMfa: true, retentionDays: 90, codeSeconds: 20, lockdown: false };
const parse = text => (text ? JSON.parse(text) : null);

export const settings = async () => ({ ...DEFAULT_SETTINGS, ...parse(await one("GET", "settings")) });
export const saveSettings = value => one("SET", "settings", JSON.stringify(value));

// Kinds: people, screens, groups, rules, admins, invites, devices.
export const get = async (kind, id) => parse(await one("HGET", kind, id));
export const all = async kind => (await one("HVALS", kind)).map(parse);
export const mapOf = list => new Map(list.map(record => [record.id, record]));
export async function need(kind, id) {
  const record = await get(kind, id);
  if (!record) throw missing();
  return record;
}
/** Store a record. Each save gives it a new `rev`, so a stale form is noticed. */
export async function put(kind, record) {
  const saved = { ...record, rev: (record.rev ?? 0) + 1 };
  await one("HSET", kind, record.id, JSON.stringify(saved));
  return saved;
}
/** Store many records in few requests, so that a big group fits within the lock's time. */
export async function putAll(kind, records) {
  for (let i = 0; i < records.length; i += 500) {
    await one("HSET", kind, ...records.slice(i, i + 500).flatMap(record => [record.id, JSON.stringify({ ...record, rev: (record.rev ?? 0) + 1 })]));
  }
}
export const remove = (kind, ...ids) => ids.length ? one("HDEL", kind, ...ids) : 0;
export function fresh(record, rev) {
  if (record.rev !== rev) throw conflict();
}

/**
 * Changes from the dashboard run one at a time. They read, check and write
 * several records, and rules such as "there is always an owner" must hold
 * when two people press save together.
 */
export async function exclusive(work) {
  const mine = newId();
  for (let tries = 0; (await one("SET", "lock", mine, "PX", 10000, "NX")) !== "OK"; tries++) {
    if (tries === 40) throw new Refusal(503, "busy");
    await new Promise(done => setTimeout(done, 40 + Math.random() * 60));
  }
  try {
    return await work();
  } finally {
    if ((await one("GET", "lock")) === mine) await one("DEL", "lock");
  }
}

// ---- logs: sorted by time, old entries leave when new ones arrive ----

const AUDIT_DAYS = 365;
const stamp = () => Date.now() + Math.floor(Math.random() * 1000) / 1000; // tells apart entries of one millisecond

// What someone should hear about at once. deploy/monitor.sh sends these on. They
// leave the server, so they say what happened but not who, where from or to whom.
const TELL = {
  "setup": "The dashboard was set up.", "login.new": "Someone signed in to the dashboard from a new browser.", "login.flood": "Many failed sign-ins to the dashboard in the last hour.",
  "password.changed": "A dashboard password was changed.", "password.reset": "A dashboard password was reset with a link.", "mfa.disabled": "Two-step verification was turned off for an account.",
  "passkey.added": "A passkey was added to an account.", "passkey.copied": "A passkey was refused: it looks copied.",
  "invite.accepted": "A new person joined the dashboard team.", "team.save": "The role or status of a team member was changed.", "team.reset": "A password reset link was made for a team member.", "team.delete": "Someone was removed from the dashboard team.",
  "keys.create": "A new API key was created.", "settings.save": "The dashboard's settings were changed.", "lockdown.on": "Lockdown started: every door is closed.", "lockdown.off": "The lockdown was lifted.",
};
export const MOST_TOLD = 100;

export async function audit(actor, op, target = "", detail = "", ip = "") {
  const at = stamp();
  const entry = { id: newId(), at, by: actor?.id ?? null, name: actor?.name ?? "", op, target, detail, ip };
  const tell = Object.hasOwn(TELL, op) ? `${new Date(at).toISOString().slice(0, 16)}Z ${detail === "recovery" ? `${TELL[op]} A recovery code was used.` : TELL[op]}` : null;
  await run(["ZADD", "audit", at, JSON.stringify(entry)], ["ZREMRANGEBYSCORE", "audit", "-inf", at - AUDIT_DAYS * 864e5],
    ...(tell ? [["RPUSH", "outbox", tell], ["LTRIM", "outbox", -MOST_TOLD, -1]] : []));
}

/**
 * Failed attempts are counted for everyone together. Beyond a number in an
 * hour they are not written down one by one: a stranger could fill the store,
 * and with it stop the doors.
 */
const FAILURES = { tell: 30, write: 300 };
export async function auditFailure(actor, op, ip) {
  const [, count] = await run(["SET", "rate:failures", 0, "EX", 3600, "NX"], ["INCR", "rate:failures"]);
  if (count <= FAILURES.write) await audit(actor, op, "", "", ip);
  if (count === FAILURES.tell) await audit(null, "login.flood", "", "", ip);
}

export async function recordEntry({ person, screen, ok, reason, settings: { zone, retentionDays } }) {
  const at = stamp();
  const entry = { id: newId(), at, ok, reason, personId: person?.id ?? null, person: person?.name ?? "", screenId: screen?.id ?? null, screen: screen?.name ?? "", site: screen?.site ?? "" };
  const { day, minutes } = local(at, zone);
  await run(
    ["ZADD", "entries", at, JSON.stringify(entry)],
    ["ZREMRANGEBYSCORE", "entries", "-inf", at - retentionDays * 864e5],
    ["HINCRBY", `day:${day}`, ok ? "ok" : "no", 1],
    ["HINCRBY", `day:${day}`, `h${Math.floor(minutes / 60)}`, ok ? 1 : 0],
    ["HINCRBY", `day:${day}`, `s:${screen?.id ?? ""}`, ok ? 1 : 0],
    ["EXPIRE", `day:${day}`, 100 * 86400],
  );
  return entry;
}

// ---- is the server itself well? ----

const BACKUP_LATE_MS = 36 * 3600e3, FULL = 0.8;

/**
 * What needs someone's attention: "storage" (nearly full, and a full store
 * stops the doors), "backup" (none for a day and a half) and "backup_copy"
 * (the same, for the copy kept elsewhere). deploy/backup.sh writes the times.
 * A hosted Redis looks after both itself.
 */
export async function health() {
  const [here, away] = await run(["GET", "backup:here"], ["GET", "backup:away"]);
  if (!process.env.REDIS_SOCKET) return [];
  const late = at => Date.now() - Number(at) > BACKUP_LATE_MS;
  const memory = await one("INFO", "memory"), read = name => Number(new RegExp(`^${name}:(\\d+)`, "m").exec(memory)?.[1] ?? 0);
  return [
    read("maxmemory") && read("used_memory") > FULL * read("maxmemory") && "storage",
    late(here) && "backup",
    away && late(away) && "backup_copy",
  ].filter(Boolean);
}

const PAGE = 30, CHUNK = 250, MOST_SCANNED = 5000;

/** Newest first. `before` is the cursor of the previous page. */
export async function readLog(log, { from = "-inf", to = "+inf", before, keep = () => true, count = PAGE }) {
  const items = [];
  let max = before ? `(${before}` : to;
  for (let scanned = 0; scanned < MOST_SCANNED; scanned += CHUNK) {
    const chunk = (await one("ZREVRANGEBYSCORE", log, max, from, "LIMIT", 0, CHUNK)).map(parse);
    for (const entry of chunk) {
      max = `(${entry.at}`;
      if (!keep(entry)) continue;
      items.push(entry);
      if (items.length === count) return { items, next: entry.at };
    }
    if (chunk.length < CHUNK) return { items, next: null };
  }
  return { items, next: Number(max.slice(1)) };
}

/** Counters of `count` days up to `last`, oldest first. */
export async function dailyCounts(last, count) {
  const days = Array.from({ length: count }, (_, i) => addDays(last, i - count + 1));
  const rows = await run(...days.map(day => ["HGETALL", `day:${day}`]));
  return rows.map((flat, i) => {
    const values = {};
    for (let j = 0; j < flat.length; j += 2) values[flat[j]] = Number(flat[j + 1]);
    return { day: days[i], ok: values.ok ?? 0, no: values.no ?? 0, values };
  });
}

/** Screens that asked for a code in the last minute: id -> time. */
export async function lastSeen(screens) {
  if (!screens.length) return new Map();
  const times = await one("MGET", ...screens.map(({ id }) => `seen:${id}`));
  return new Map(screens.map(({ id }, i) => [id, Number(times[i]) || null]));
}
