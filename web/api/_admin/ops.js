// Everything the dashboard can ask for, with the permission each call needs.
// Writes run one at a time (see `exclusive`) and are written to the audit log.
import { lowContrast } from "../../space/art.js";
import { INVITE_S, RESET_S, dropLink, makeLink, needSudo, publicAdmin } from "./auth.js";
import { newId, newToken, sha256 } from "./crypto.js";
import { all, audit, dailyCounts, exclusive, fresh, get, health, lastSeen, mapOf, need, put, putAll, readLog, remove, saveSettings, settings } from "./data.js";
import { Refusal, conflict, forbidden, invalid } from "./errors.js";
import { SCOPES } from "./keys.js";
import { coversPerson, coversScreen, decide } from "./policy.js";
import { one, run } from "./redis.js";
import { ROLES, can, mayManage } from "./roles.js";
import { addDays, local, moment, validZone } from "./time.js";
import * as check from "./validate.js";

const MOST = { people: 10000, screens: 10000, groups: 200, rules: 500, designs: 100, keys: 50, admins: 200 };
const HOUR = 3600e3; // changes to who can enter ask for the password once an hour, those to accounts every ten minutes
const LINK_S = 15 * 60, ENROLL_S = 48 * 3600, ONLINE_MS = 60e3;
const CODE_SECONDS = { min: 10, max: 300 }; // how long a code stays on a screen

async function room(kind, extra = 1) {
  if ((await one("HLEN", kind)) + extra > MOST[kind]) throw new Refusal(409, "too_many");
}

/** The record being edited, or a new one when the form has no id. */
async function draft(kind, input, blank = {}) {
  if (input.id === undefined) {
    await room(kind);
    return { id: newId(), createdAt: Date.now(), ...blank };
  }
  const record = await need(kind, check.id(input));
  fresh(record, input.rev);
  return record;
}

const changed = (before, after) => Object.keys(after).filter(key => !["rev", "epoch", "browsers"].includes(key) && JSON.stringify(before[key]) !== JSON.stringify(after[key])).join(", ");
const byName = (a, b) => a.name.localeCompare(b.name);

async function store(ctx, kind, before, after, op) {
  const saved = await put(kind, after);
  await audit(ctx.admin ?? ctx.actor, op, after.name ?? after.email, before.rev ? changed(before, after) : "new", ctx.ip);
  return saved;
}

// ---- what a screen looks like to the dashboard ----

const publicScreen = ({ keyHash, ...screen }, seen) => ({ ...screen, paired: Boolean(keyHash), seen, online: Boolean(seen && Date.now() - seen < ONLINE_MS) });
export async function listScreens() {
  const screens = await all("screens");
  const seen = await lastSeen(screens);
  return screens.map(screen => publicScreen(screen, seen.get(screen.id))).sort(byName);
}

// ---- people: also used by the external API ----

export function readPerson(input, person, groups) {
  const next = {
    ...person,
    name: check.text(input, "name"),
    email: check.email(input, "email", { optional: true }),
    phone: check.phone(input),
    ref: check.text(input, "ref", { min: 0, max: 64 }),
    groups: check.ids(input, "groups", groups, 50),
    from: check.day(input, "from"),
    until: check.day(input, "until"),
    status: check.choice(input, "status", ["active", "suspended"]),
  };
  if (next.from && next.until && next.from > next.until) throw invalid("until", "before_start");
  return next;
}

export async function savePerson(ctx, input) {
  const before = await draft("people", input, { device: null });
  const next = readPerson(input, before, mapOf(await all("groups")));
  if (next.ref && (await all("people")).some(other => other.id !== next.id && other.ref === next.ref)) throw invalid("ref", "taken");
  return store(ctx, "people", before, next, "people.save");
}

async function dropFromRules(field, list, ids) {
  const touched = (await all("rules")).filter(rule => rule[field][list].some(id => ids.includes(id)));
  await putAll("rules", touched.map(rule => ({ ...rule, [field]: { ...rule[field], [list]: rule[field][list].filter(id => !ids.includes(id)) } })));
}

const DESIGN = { name: "Cloud", shape: "Cloud", motion: "Orbit", speed: 1, colors: { start: "#33a5ef", end: "#3381da", background: "#ffffff" }, title: "", subtitle: "" };
export const designOf = async screen => (screen.designId && (await get("designs", screen.designId))) || DESIGN;

function readColors({ colors }) {
  const read = field => {
    if (!/^#[0-9a-f]{6}$/i.test(colors?.[field] ?? "")) throw invalid(field);
    return colors[field].toLowerCase();
  };
  const result = { start: read("start"), end: read("end"), background: read("background") };
  // Such colours cannot be scanned: the dots vanish against the background.
  if (lowContrast(result)) throw invalid("colors", "low_contrast");
  return result;
}

function targets(ctx, target) {
  if (target.id === ctx.admin.id || !mayManage(ctx.admin.role, target.role)) throw forbidden();
}

async function keepAnOwner(leaving) {
  const owners = (await all("admins")).filter(({ id, role, status }) => role === "owner" && status === "active" && id !== leaving.id);
  if (!owners.length) throw new Refusal(409, "last_owner");
}

const publicKey = ({ hash, ...key }) => key;

const READS = {
  "overview": ["overview", async ({ admin }) => {
    const [config, screens, people, rules, failing] = await Promise.all([settings(), listScreens(), all("people"), all("rules"), can(admin.role, "audit.read") ? health() : []]);
    const today = local(Date.now(), config.zone).day;
    const [days, recent] = await Promise.all([dailyCounts(today, 60), readLog("entries", { count: 12 })]);
    const active = screens.filter(({ status }) => status === "active");
    const soon = addDays(today, 7);
    const enabled = rules.filter(rule => rule.enabled);
    const alerts = [
      ...failing.map(kind => ({ kind })),
      ...active.filter(({ paired, online }) => paired && !online).map(({ id, name }) => ({ kind: "offline", id, name })),
      ...active.filter(({ paired }) => !paired).map(({ id, name }) => ({ kind: "unpaired", id, name })),
      ...active.filter(screen => !enabled.some(rule => coversScreen(rule, screen))).map(({ id, name }) => ({ kind: "closed", id, name })),
      ...people.filter(({ status, until }) => status === "active" && until && until >= today && until <= soon).map(({ id, name, until }) => ({ kind: "ending", id, name, until })),
    ];
    return {
      today, lockdown: config.lockdown, days: days.map(({ day, ok, no }) => ({ day, ok, no })), hours: Array.from({ length: 24 }, (_, hour) => days.slice(-7).reduce((sum, { values }) => sum + (values[`h${hour}`] ?? 0), 0)),
      doors: screens.map(({ id, name }) => ({ id, name, count: days.at(-1).values[`s:${id}`] ?? 0 })).filter(({ count }) => count).sort((a, b) => b.count - a.count).slice(0, 3),
      totals: { people: people.length, activePeople: people.filter(({ status }) => status === "active").length, screens: screens.length, activeScreens: active.length, online: active.filter(({ online }) => online).length, rules: enabled.length },
      people: people.sort((a, b) => b.createdAt - a.createdAt).slice(0, 12).map(({ id, name, status }) => ({ id, name, status })),
      screens: screens.slice(0, 8), designs: await all("designs"),
      alerts: alerts.slice(0, 20), alertCount: alerts.length, recent: recent.items,
    };
  }],

  /** The scans of one day, to draw: when, at which screen and whether it opened. No names. */
  "day": ["overview", async ({ input }) => {
    const { zone } = await settings(), now = local(Date.now(), zone);
    const day = check.day(input, "day") || now.day;
    const { items } = await readLog("entries", { from: moment(day, 0, zone), to: `(${moment(addDays(day, 1), 0, zone)}`, count: 3000 });
    const doors = [...new Map(items.map(({ screenId, screen }) => [screenId, { id: screenId, name: screen }])).values()];
    const place = new Map(doors.map(({ id }, i) => [id, i]));
    return { day, today: now.day, minute: now.minutes, doors, scans: items.map(({ at, screenId, ok }) => [local(at, zone).minutes, place.get(screenId), ok ? 1 : 0]).reverse() };
  }],

  "screens.list": ["screens.read", async () => ({ screens: await listScreens(), designs: (await all("designs")).sort(byName), codeSeconds: (await settings()).codeSeconds })],
  "people.list": ["people.read", async () => ({ people: (await all("people")).sort(byName), groups: (await all("groups")).sort(byName) })],
  "rules.list": ["rules.read", async () => {
    const [rules, groups, people, screens] = await Promise.all(["rules", "groups", "people", "screens"].map(all));
    const slim = list => list.map(({ id, name, site, groups: of }) => ({ id, name, site, groups: of })).sort(byName);
    return { rules: rules.sort(byName), groups: groups.sort(byName), people: slim(people), screens: slim(screens) };
  }],

  /** Would this person get in? The same decision the door makes. */
  "rules.check": ["rules.read", async ({ input }) => {
    const [person, screen, rules, config] = await Promise.all([need("people", check.id(input, "personId")), need("screens", check.id(input, "screenId")), all("rules"), settings()]);
    const day = check.day(input, "day"), at = check.clock(input, "time");
    if (!day) throw invalid("day", "required");
    const verdict = decide({ person, screen, rules, settings: config, at: moment(day, Number(at.slice(0, 2)) * 60 + Number(at.slice(3)), config.zone) });
    return { ...verdict, rules: rules.filter(rule => coversPerson(rule, person) && coversScreen(rule, screen)).map(({ name, enabled, days, from, to }) => ({ name, enabled, days, from, to })) };
  }],

  "activity.list": ["activity.read", async ({ input, admin, ip }) => {
    if (input.export === true) await audit(admin, "activity.export", "", "", ip);
    const { zone } = await settings();
    const from = check.day(input, "from"), until = check.day(input, "until");
    const result = check.choice({ result: input.result ?? "all" }, "result", ["all", "ok", "no"]);
    const words = check.text(input, "search", { min: 0 }).toLowerCase();
    const { personId, screenId } = input;
    return readLog("entries", {
      from: from ? moment(from, 0, zone) : "-inf",
      to: until ? `(${moment(addDays(until, 1), 0, zone)}` : "+inf",
      before: Number.isFinite(input.before) ? input.before : undefined,
      count: input.export === true ? 5000 : 30,
      keep: entry => (result === "all" || entry.ok === (result === "ok")) && (!personId || entry.personId === personId) && (!screenId || entry.screenId === screenId) &&
        (!words || `${entry.person} ${entry.screen} ${entry.site}`.toLowerCase().includes(words)),
    });
  }],

  "audit.list": ["audit.read", ({ input }) => readLog("audit", { before: Number.isFinite(input.before) ? input.before : undefined })],
  "team.list": ["team.read", async () => {
    const now = Date.now();
    return { admins: (await all("admins")).map(publicAdmin).sort(byName), invites: (await all("invites")).filter(({ expiresAt }) => expiresAt > now) };
  }],
  "keys.list": ["settings.write", async () => {
    const keys = await all("keys");
    const used = keys.length ? await one("MGET", ...keys.map(({ id }) => `key-used:${id}`)) : [];
    return { keys: keys.map((key, i) => ({ ...publicKey(key), usedAt: Number(used[i]) || null })).sort(byName), scopes: SCOPES };
  }],
  "settings.get": ["overview", settings],
};

const WRITES = {
  "screens.save": ["screens.write", async ctx => {
    const { input } = ctx;
    const before = await draft("screens", input, { keyHash: null });
    const designId = input.designId ? check.id(input, "designId") : null;
    if (designId) await need("designs", designId);
    const saved = await store(ctx, "screens", before, {
      ...before, name: check.text(input, "name"), site: check.text(input, "site", { max: 60 }), note: check.text(input, "note", { min: 0, max: 200 }),
      status: check.choice(input, "status", ["active", "disabled"]), designId,
      codeSeconds: input.codeSeconds == null ? null : check.whole(input, "codeSeconds", CODE_SECONDS), // null: as in the settings
    }, "screens.save");
    return publicScreen(saved, null);
  }],
  /** A link that turns one browser into this screen. The old one stops at once when the link is used. */
  "screens.pair": ["screens.write", async ctx => {
    const screen = await need("screens", check.id(ctx.input));
    await audit(ctx.admin, "screens.pair", screen.name, "", ctx.ip);
    return { token: await makeLink("pair", { id: screen.id }, LINK_S), seconds: LINK_S };
  }, HOUR],
  "screens.unpair": ["screens.write", async ctx => {
    const screen = await need("screens", check.id(ctx.input));
    await dropLink("pair", screen.id);
    await put("screens", { ...screen, keyHash: null });
    await one("DEL", `seen:${screen.id}`);
    await audit(ctx.admin, "screens.unpair", screen.name, "", ctx.ip);
  }],
  "screens.delete": ["screens.write", async ctx => {
    const screen = await need("screens", check.id(ctx.input));
    await dropLink("pair", screen.id);
    await remove("screens", screen.id);
    await dropFromRules("where", "screens", [screen.id]);
    await audit(ctx.admin, "screens.delete", screen.name, "", ctx.ip);
  }],

  "designs.save": ["screens.write", async ctx => {
    const { input } = ctx;
    const before = await draft("designs", input);
    const speed = Math.round(input.speed * 10) / 10;
    if (!(speed >= 0.6 && speed <= 1.6)) throw invalid("speed");
    return store(ctx, "designs", before, {
      ...before, name: check.text(input, "name", { max: 40 }), shape: check.choice(input, "shape", ["Cloud", "Seed", "Night", "Sphere"]), motion: check.choice(input, "motion", ["Orbit", "Bloom", "Wave"]),
      speed, colors: readColors(input), title: check.text(input, "title", { min: 0, max: 60 }), subtitle: check.text(input, "subtitle", { min: 0, max: 100 }),
    }, "designs.save");
  }],
  "designs.delete": ["screens.write", async ctx => {
    const design = await need("designs", check.id(ctx.input));
    await putAll("screens", (await all("screens")).filter(({ designId }) => designId === design.id).map(screen => ({ ...screen, designId: null })));
    await remove("designs", design.id);
    await audit(ctx.admin, "designs.delete", design.name, "", ctx.ip);
  }],

  "people.save": ["people.write", ctx => savePerson(ctx, ctx.input), HOUR],
  "people.import": ["people.write", async ctx => {
    const { rows } = ctx.input;
    if (!Array.isArray(rows) || !rows.length || rows.length > 500) throw invalid("rows");
    await room("people", rows.length);
    const groups = await all("groups"), taken = new Set((await all("people")).map(({ ref }) => ref).filter(Boolean));
    // Check every row first: a file goes in whole or not at all.
    const people = rows.map((row, i) => {
      try {
        const names = String(row?.groups ?? "").split(/[;|]/).map(name => name.trim()).filter(Boolean);
        const wanted = names.map(name => groups.find(group => group.name === name)?.id ?? "");
        const person = readPerson({ ...row, groups: wanted, status: "active" }, { id: newId(), createdAt: Date.now(), device: null }, mapOf(groups));
        if (person.ref && taken.has(person.ref)) throw invalid("ref", "taken");
        taken.add(person.ref);
        return person;
      } catch (error) {
        if (error instanceof Refusal) throw new Refusal(400, "invalid", { ...error.extra, row: i + 1 });
        throw error;
      }
    });
    await putAll("people", people);
    await audit(ctx.admin, "people.import", "", String(people.length), ctx.ip);
    return { count: people.length };
  }, HOUR],
  /** A link that puts the pass on this person's phone, and takes it off the previous one. */
  "people.invite": ["people.write", async ctx => {
    const person = await need("people", check.id(ctx.input));
    await audit(ctx.admin, "people.invite", person.name, "", ctx.ip);
    return { token: await makeLink("enroll", { id: person.id }, ENROLL_S), seconds: ENROLL_S };
  }, HOUR],
  "people.revoke": ["people.write", async ctx => {
    const person = await need("people", check.id(ctx.input));
    await dropLink("enroll", person.id);
    if (person.device) await remove("devices", person.device.id);
    await put("people", { ...person, device: null });
    await audit(ctx.admin, "people.revoke", person.name, "", ctx.ip);
  }],
  "people.delete": ["people.write", async ctx => {
    const person = await need("people", check.id(ctx.input));
    await dropLink("enroll", person.id);
    if (person.device) await remove("devices", person.device.id);
    await remove("people", person.id);
    await dropFromRules("who", "people", [person.id]);
    await audit(ctx.admin, "people.delete", person.name, "", ctx.ip);
  }],

  "groups.save": ["rules.write", async ctx => {
    const before = await draft("groups", ctx.input);
    const name = check.text(ctx.input, "name", { max: 40 });
    if (/[;|]/.test(name)) throw invalid("name");
    if ((await all("groups")).some(other => other.id !== before.id && other.name === name)) throw invalid("name", "taken");
    return store(ctx, "groups", before, { ...before, name }, "groups.save");
  }],
  "groups.delete": ["rules.write", async ctx => {
    const group = await need("groups", check.id(ctx.input));
    await putAll("people", (await all("people")).filter(({ groups }) => groups.includes(group.id)).map(person => ({ ...person, groups: person.groups.filter(id => id !== group.id) })));
    await dropFromRules("who", "groups", [group.id]);
    await remove("groups", group.id);
    await audit(ctx.admin, "groups.delete", group.name, "", ctx.ip);
  }],

  "rules.save": ["rules.write", async ctx => {
    const { input } = ctx;
    const before = await draft("rules", input);
    const [groups, people, screens] = await Promise.all(["groups", "people", "screens"].map(all));
    const { who = {}, where = {}, days } = input;
    if (!Array.isArray(days) || !days.length || days.some(day => !Number.isInteger(day) || day < 0 || day > 6)) throw invalid("days", "required");
    const next = {
      ...before, name: check.text(input, "name"), enabled: check.flag(input, "enabled"),
      who: { all: check.flag(who, "all"), groups: check.ids(who, "groups", mapOf(groups)), people: check.ids(who, "people", mapOf(people)) },
      where: { all: check.flag(where, "all"), sites: check.ids(where, "sites", new Map(screens.map(({ site }) => [site, 1]))), screens: check.ids(where, "screens", mapOf(screens)) },
      days: [...new Set(days)].sort(), from: check.clock(input, "from"), to: check.clock(input, "to"),
    };
    if (next.from === next.to || next.from === "24:00") throw invalid("to", "same_time");
    if (next.who.all) next.who = { all: true, groups: [], people: [] };
    else if (!next.who.groups.length && !next.who.people.length) throw invalid("who", "required");
    if (next.where.all) next.where = { all: true, sites: [], screens: [] };
    else if (!next.where.sites.length && !next.where.screens.length) throw invalid("where", "required");
    return store(ctx, "rules", before, next, "rules.save");
  }, HOUR],
  "rules.delete": ["rules.write", async ctx => {
    const rule = await need("rules", check.id(ctx.input));
    await remove("rules", rule.id);
    await audit(ctx.admin, "rules.delete", rule.name, "", ctx.ip);
  }],

  "team.invite": ["team.write", async ctx => {
    const { input, admin } = ctx;
    const mail = check.email(input), name = check.text(input, "name"), role = check.choice(input, "role", ROLES);
    if (!mayManage(admin.role, role)) throw forbidden();
    if ((await all("admins")).some(other => other.email === mail)) throw invalid("email", "taken");
    await room("admins");
    for (const old of await all("invites")) if (old.email === mail || old.expiresAt < Date.now()) await remove("invites", old.id);
    const invite = { id: newId(), email: mail, name, role, by: admin.name, byId: admin.id, expiresAt: Date.now() + INVITE_S * 1000 };
    await put("invites", invite);
    await audit(admin, "team.invite", mail, role, ctx.ip);
    return { token: await makeLink("invite", { id: invite.id }, INVITE_S), seconds: INVITE_S };
  }, "sudo"],
  "team.uninvite": ["team.write", async ctx => {
    const invite = await need("invites", check.id(ctx.input));
    if (!mayManage(ctx.admin.role, invite.role)) throw forbidden();
    await dropLink("invite", invite.id);
    await remove("invites", invite.id);
    await audit(ctx.admin, "team.uninvite", invite.email, "", ctx.ip);
  }],
  "team.save": ["team.write", async ctx => {
    const { input, admin } = ctx;
    const target = await need("admins", check.id(input));
    fresh(target, input.rev);
    const role = check.choice(input, "role", ROLES), status = check.choice(input, "status", ["active", "suspended"]);
    targets(ctx, target);
    if (!mayManage(admin.role, role)) throw forbidden();
    if (target.role === "owner" && (role !== "owner" || status !== "active")) await keepAnOwner(target);
    return publicAdmin(await store(ctx, "admins", target, { ...target, role, status, epoch: target.epoch + 1, browsers: [] }, "team.save"));
  }, "sudo"],
  "team.reset": ["team.write", async ctx => {
    const target = await need("admins", check.id(ctx.input));
    targets(ctx, target);
    const clearMfa = check.flag(ctx.input, "clearMfa");
    await audit(ctx.admin, "team.reset", target.email, clearMfa ? "mfa" : "", ctx.ip);
    return { token: await makeLink("reset", { id: target.id, clearMfa, epoch: target.epoch, by: ctx.admin.id }, RESET_S), seconds: RESET_S };
  }, "sudo"],
  "team.delete": ["team.write", async ctx => {
    const target = await need("admins", check.id(ctx.input));
    targets(ctx, target);
    if (target.role === "owner") await keepAnOwner(target);
    await remove("admins", target.id);
    await audit(ctx.admin, "team.delete", target.email, "", ctx.ip);
  }, "sudo"],

  "keys.create": ["settings.write", async ctx => {
    const { input } = ctx;
    await room("keys");
    const scopes = check.ids(input, "scopes", new Map(SCOPES.map(scope => [scope, 1])));
    if (!scopes.length) throw invalid("scopes", "required");
    const days = check.choice(input, "days", [30, 90, 365]);
    const id = newId(), secret = newToken();
    const key = { id, name: check.text(input, "name", { max: 40 }), scopes, networks: check.networks(input, "networks"), hash: sha256(secret), createdAt: Date.now(), expiresAt: Date.now() + days * 864e5, by: ctx.admin.name };
    await put("keys", key);
    await audit(ctx.admin, "keys.create", key.name, scopes.join(", "), ctx.ip);
    return { key: `mqk_${id}_${secret}` }; // shown once: only the hash is kept
  }, "sudo"],
  "keys.delete": ["settings.write", async ctx => {
    const key = await need("keys", check.id(ctx.input));
    await remove("keys", key.id);
    await one("DEL", `key-used:${key.id}`);
    await audit(ctx.admin, "keys.delete", key.name, "", ctx.ip);
  }],

  "settings.save": ["settings.write", async ctx => {
    const { input, admin } = ctx;
    const before = await settings();
    if (!validZone(input.zone)) throw invalid("zone");
    const next = { ...before, org: check.text(input, "org"), zone: input.zone, requireMfa: check.flag(input, "requireMfa"), retentionDays: check.choice(input, "retentionDays", [30, 90, 180, 365]), codeSeconds: check.whole(input, "codeSeconds", CODE_SECONDS) };
    if (next.requireMfa && !admin.totp) throw invalid("requireMfa", "own_mfa_first");
    await saveSettings(next);
    await audit(admin, "settings.save", "", changed(before, next), ctx.ip);
    return next;
  }, "sudo"],
  /** Closes every door. Opening them again asks for the password. */
  "lockdown": ["lockdown", async ctx => {
    const on = check.flag(ctx.input, "on");
    if (!on) needSudo(ctx);
    const before = await settings();
    if (before.lockdown === on) throw conflict();
    await saveSettings({ ...before, lockdown: on });
    await audit(ctx.admin, on ? "lockdown.on" : "lockdown.off", "", "", ctx.ip);
  }],
};

const OPS = new Map([
  ...Object.entries(READS).map(([name, [permission, work]]) => [name, { permission, work }]),
  ...Object.entries(WRITES).map(([name, [permission, work, sudo]]) => [name, { permission, sudo, work: ctx => exclusive(() => work(ctx)) }]),
]);

export async function perform(ctx) {
  const op = OPS.get(ctx.op);
  if (!op) throw new Refusal(400, "bad_request");
  if (!can(ctx.admin.role, op.permission)) throw forbidden();
  if (op.sudo) needSudo(ctx, op.sudo === "sudo" ? undefined : op.sudo);
  return op.work(ctx);
}
