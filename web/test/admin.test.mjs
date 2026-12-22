// The dashboard's server: accounts, permissions, entry rules, doors, phones
// and the external API. Runs in memory, or against a real Redis, which it
// EMPTIES, when TEST_REDIS_SOCKET names the socket of a throwaway one.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, beforeEach, test } from "node:test";

process.env.ADMIN_SECRET = "test-secret-that-is-long-enough-12345";
if (process.env.TEST_REDIS_SOCKET) process.env.REDIS_SOCKET = process.env.TEST_REDIS_SOCKET;

const { default: admin } = await import("../api/admin.js");
const { default: access } = await import("../api/access.js");
const { default: codes } = await import("../api/v1/codes.js");
const { default: verify } = await import("../api/v1/verify.js");
const { default: peopleApi } = await import("../api/v1/people.js");
const { default: entriesApi } = await import("../api/v1/entries.js");
const { awaitResult, finishCode, issueCode } = await import("../api/_admin/codes.js");
const { clearMemory, one } = await import("../api/_admin/redis.js");
const { disconnect, transaction } = await import("../api/_admin/socket.js");
const { matchTotp, newTotpSecret, totpCode } = await import("../api/_admin/crypto.js");
const { decide } = await import("../api/_admin/policy.js");
const { moment } = await import("../api/_admin/time.js");
const { PALETTES, SHAPES } = await import("../space/art.js");

const flush = async () => {
  if (process.env.REDIS_SOCKET) await transaction(process.env.REDIS_SOCKET, [["FLUSHALL"]]);
  else clearMemory();
};
after(disconnect);
beforeEach(flush);

/** A browser: keeps cookies and sends what a page of our own would. */
class Browser {
  cookies = {};
  address = "10.0.0.1";
  async send(handler, op, input = {}, headers = {}, method = "POST") {
    const res = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(text) { this.body = JSON.parse(text); } };
    const cookie = Object.entries(this.cookies).map(pair => pair.join("=")).join("; ");
    await handler({
      method, url: "/api", body: { op, input }, socket: { remoteAddress: this.address },
      headers: { host: "qr.test", origin: "https://qr.test", "x-mq": "1", "content-type": "application/json", cookie, ...headers },
    }, res);
    this.setCookie = res.headers["Set-Cookie"];
    const [, name, value] = /^([^=]+)=([^;]*)/.exec(this.setCookie ?? "") ?? [];
    if (name) this.cookies[name] = value;
    return { status: res.statusCode, data: res.body.data, error: res.body.error };
  }
  admin = (...args) => this.send(admin, ...args);
  access = (...args) => this.send(access, ...args);
  async ok(op, input) {
    const { data, error } = await this.admin(op, input);
    assert.equal(error, undefined, `${op}: ${JSON.stringify(error)}`);
    return data;
  }
}

const PASSWORD = "correct-horse-battery";
/** Visit an empty dashboard and return the passwords it writes to the log. */
async function firstVisit(visits = 1) {
  const log = console.log, lines = [];
  console.log = line => lines.push(line);
  try {
    await Promise.all(Array.from({ length: visits }, () => new Browser().ok("auth.state")));
  } finally {
    console.log = log;
  }
  return lines.map(line => /Password: (\S+)/.exec(line)[1]);
}
async function owner({ mfa = false } = {}) {
  const me = new Browser(), [password] = await firstVisit();
  await me.ok("auth.login", { email: "admin", password });
  await me.ok("me.firstPassword", { name: "Dana Owner", password: PASSWORD });
  const { secret } = await me.ok("me.mfaBegin");
  const { codes: recovery } = await me.ok("me.mfaEnable", { code: totpCode(secret, Math.floor(Date.now() / 30000)) });
  if (!mfa) await me.ok("settings.save", { org: "Gym", zone: "Asia/Jerusalem", requireMfa: false, retentionDays: 90, codeSeconds: 20 });
  return Object.assign(me, { secret, recovery });
}
async function member(boss, role, email = `${role}@example.com`) {
  const { token } = await boss.ok("team.invite", { email, name: role, role });
  const them = new Browser();
  await them.ok("auth.accept", { token, name: role, password: PASSWORD });
  return them;
}
const ALWAYS = { days: [0, 1, 2, 3, 4, 5, 6], from: "00:00", to: "24:00", enabled: true };
const EVERYWHERE = { all: true, sites: [], screens: [] };
const person = (extra = {}) => ({ name: "Maya", status: "active", groups: [], ...extra });

async function phoneFor(boss, id) {
  const { token } = await boss.ok("people.invite", { id });
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const phone = new Browser();
  const { data, error } = await phone.access("pass.enroll", { token, publicKey: publicKey.export({ format: "jwk" }) });
  assert.equal(error, undefined);
  phone.sign = code => crypto.sign("sha256", Buffer.from(`mq-enter:${data.deviceId}:${code}`), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
  phone.scan = (code, signature = phone.sign(code)) => phone.access("pass.enter", { deviceId: data.deviceId, code, signature });
  return phone;
}
async function screenFor(boss, id) {
  const { token } = await boss.ok("screens.pair", { id });
  const display = new Browser();
  assert.equal((await display.access("door.pair", { token })).status, 200);
  assert.equal((await new Browser().access("door.pair", { token })).error.code, "link_expired");
  return display;
}
async function door() {
  const boss = await owner();
  const screen = await boss.ok("screens.save", { name: "Front", site: "North", status: "active" });
  const maya = await boss.ok("people.save", person());
  return { boss, screen, maya, display: await screenFor(boss, screen.id), phone: await phoneFor(boss, maya.id) };
}

test("the first visit creates one owner, whose password must be replaced", async () => {
  const passwords = await firstVisit(5);
  assert.equal(passwords.length, 1, "five visits at once");
  assert.deepEqual(await firstVisit(), [], "not again");
  const me = new Browser();
  assert.deepEqual(await me.ok("auth.state"), { stage: "login" }, "the page learns nothing");
  await me.ok("auth.login", { email: "admin", password: passwords[0] });
  assert.equal((await me.admin("auth.state")).data.stage, "new_password");
  for (const op of ["people.list", "me.mfaBegin", "team.invite"]) assert.equal((await me.admin(op)).error.code, "new_password");
  await me.ok("me.firstPassword", { name: "Dana", password: PASSWORD });
  assert.equal((await new Browser().admin("auth.login", { email: "admin", password: passwords[0] })).error.code, "bad_login");
  assert.equal((await me.admin("auth.state")).data.stage, "mfa_setup");
  assert.equal((await me.admin("people.list")).error.code, "mfa_setup", "two-step verification comes before anything else");
});

test("a lost first password is replaced by the next deployment, but only before it was used", async () => {
  const [lost] = await firstVisit();
  process.env.VERCEL_DEPLOYMENT_ID = "next";
  try {
    const [password] = await firstVisit();
    assert.equal((await new Browser().admin("auth.login", { email: "admin", password: lost })).error.code, "bad_login");
    const me = new Browser();
    await me.ok("auth.login", { email: "admin", password });
    await me.ok("me.firstPassword", { name: "Dana", password: PASSWORD });
    process.env.VERCEL_DEPLOYMENT_ID = "later";
    assert.deepEqual(await firstVisit(), []);
  } finally {
    delete process.env.VERCEL_DEPLOYMENT_ID;
  }
});

test("signing in: password, then a code that works once", async () => {
  const boss = await owner({ mfa: true });
  const me = new Browser();
  assert.equal((await me.admin("auth.login", { email: "admin", password: "wrong" })).error.code, "bad_login");
  assert.equal((await me.admin("auth.login", { email: "nobody@example.com", password: "wrong" })).error.code, "bad_login");
  await me.ok("auth.login", { email: "Admin", password: PASSWORD });
  assert.equal((await me.admin("people.list")).error.code, "signed_out", "a password alone opens nothing");
  const used = totpCode(boss.secret, Math.floor(Date.now() / 30000));
  assert.equal((await me.admin("auth.verify", { code: used })).error.reason, "wrong", "the code from enabling was used");
  const half = me.cookies["__Host-mqadmin"];
  await me.ok("auth.verify", { code: boss.recovery[0].toLowerCase() });
  assert.notEqual(me.cookies["__Host-mqadmin"], half, "the session id changes");
  await me.ok("people.list");
  const again = new Browser();
  await again.ok("auth.login", { email: "admin", password: PASSWORD });
  assert.equal((await again.admin("auth.verify", { code: boss.recovery[0] })).status, 400, "a recovery code works once");
});

test("the session cookie is locked down, and sign-out ends it on the server", async () => {
  const boss = await owner();
  await boss.ok("me.signOutEverywhere");
  assert.match(boss.setCookie, /^__Host-mqadmin=[\w-]{43}; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Strict$/);
  const copy = new Browser();
  copy.cookies = { ...boss.cookies };
  await boss.ok("auth.logout");
  assert.equal((await copy.admin("people.list")).error.code, "signed_out");
});

test("guessing passwords is stopped", async () => {
  await owner();
  const thief = new Browser();
  thief.address = "10.6.6.6";
  const answers = [];
  for (let i = 0; i < 9; i++) answers.push((await thief.admin("auth.login", { email: "admin", password: `guess-${i}` })).error.code);
  assert.deepEqual(answers.slice(-2), ["bad_login", "rate_limited"]);
  assert.equal((await thief.admin("auth.login", { email: "admin", password: PASSWORD })).status, 429);
  await new Browser().ok("auth.login", { email: "admin", password: PASSWORD }); // others are not locked out
});

test("requests from other sites are refused", async () => {
  const boss = await owner();
  for (const headers of [{ origin: "https://evil.test" }, { origin: undefined }, { "x-mq": undefined }, { "sec-fetch-site": "cross-site" }, { "content-type": "text/plain" }]) {
    assert.ok([403, 415].includes((await boss.admin("people.list", {}, headers)).status), JSON.stringify(headers));
  }
  assert.equal((await boss.admin("people.list", {}, {}, "GET")).status, 405);
  for (const op of ["__proto__", "constructor", "toString"]) assert.equal((await boss.admin(op)).status, 400);
});

test("each role can do only its part", async () => {
  const boss = await owner();
  const viewer = await member(boss, "viewer"), operator = await member(boss, "operator"), manager = await member(boss, "admin");
  const refused = async (who, op, input) => assert.equal((await who.admin(op, input)).status, 403, op);
  await viewer.ok("people.list");
  for (const op of ["people.save", "screens.save", "designs.save", "rules.save", "lockdown", "team.list", "audit.list", "keys.list", "settings.save"]) await refused(viewer, op, {});
  await operator.ok("people.save", person());
  for (const op of ["screens.save", "rules.save", "groups.save", "team.invite", "audit.list", "keys.create"]) await refused(operator, op, {});
  await manager.ok("audit.list");
  for (const role of ["owner", "admin"]) await refused(manager, "team.invite", { email: "x@example.com", name: "x", role });
  for (const op of ["keys.create", "settings.save"]) await refused(manager, op, {});
  const { admins } = await manager.ok("team.list");
  assert.ok(!JSON.stringify(admins).includes("password"), "no hashes leave the server");
  const dana = admins.find(({ role }) => role === "owner"), self = admins.find(({ role }) => role === "admin");
  await refused(manager, "team.save", { id: dana.id, rev: dana.rev, role: "viewer", status: "active" });
  await refused(manager, "team.save", { id: self.id, rev: self.rev, role: "owner", status: "active" });
  await refused(manager, "team.reset", { id: dana.id, clearMfa: true });
});

test("a changed role or a suspension ends open sessions", async () => {
  const boss = await owner();
  const viewer = await member(boss, "viewer");
  const { admins } = await boss.ok("team.list");
  const { id, rev } = admins.find(({ role }) => role === "viewer");
  await boss.ok("team.save", { id, rev, role: "viewer", status: "suspended" });
  assert.equal((await viewer.admin("people.list")).error.code, "signed_out");
  assert.equal((await new Browser().admin("auth.login", { email: "viewer@example.com", password: PASSWORD })).error.code, "bad_login");
  assert.equal((await boss.admin("team.save", { id, rev, role: "admin", status: "active" })).error.code, "conflict", "a stale form is refused");
});

test("sensitive changes ask for the password again", async () => {
  const boss = await owner();
  const key = crypto.createHash("sha256").update(boss.cookies["__Host-mqadmin"]).digest("base64url");
  const session = JSON.parse(await one("GET", `session:${key}`));
  await one("SET", `session:${key}`, JSON.stringify({ ...session, sudo: 0 }), "EX", 60);
  const form = { name: "Server", scopes: ["codes.create"], days: 30 };
  assert.equal((await boss.admin("keys.create", form)).error.code, "reauth");
  assert.equal((await boss.admin("me.confirm", { password: "nope" })).error.reason, "wrong");
  await boss.ok("me.confirm", { password: PASSWORD });
  await boss.ok("keys.create", form);
});

test("an invitation works once, a reset ends sessions, and secrets are stored hashed or sealed", async () => {
  const boss = await owner();
  const { token } = await boss.ok("team.invite", { email: "v@example.com", name: "V", role: "viewer" });
  assert.equal((await new Browser().admin("auth.accept", { token, name: "V", password: "short" })).error.reason, "too_short");
  const viewer = new Browser();
  await viewer.ok("auth.accept", { token, name: "V", password: PASSWORD });
  assert.equal((await new Browser().admin("auth.accept", { token, name: "V", password: PASSWORD })).error.code, "link_expired");
  const { admins } = await boss.ok("team.list");
  const reset = await boss.ok("team.reset", { id: admins.find(({ email }) => email === "v@example.com").id, clearMfa: false });
  await new Browser().ok("auth.accept", { token: reset.token, password: "another-long-secret" });
  assert.equal((await viewer.admin("people.list")).error.code, "signed_out");
  const stored = (await one("HVALS", "admins")).join();
  assert.ok(![PASSWORD, boss.secret, ...boss.recovery].some(secret => stored.includes(secret)));
});

test("every look of the Space page can be saved as a design", async () => {
  const boss = await owner();
  const design = { name: "Look", motion: "Orbit", speed: 1, title: "", subtitle: "" };
  for (const shape of SHAPES) {
    assert.equal((await boss.ok("designs.save", { ...design, shape, colors: PALETTES[shape] })).shape, shape);
  }
  assert.equal((await boss.admin("designs.save", { ...design, shape: "Cube", colors: PALETTES.Cloud })).error.field, "shape");
});

test("a door that waits hears of a scan at once, and of nothing after its wait", async () => {
  const slow = 3000, code = (await issueCode({ screenId: "s" })).code;
  const asked = performance.now(), waiting = awaitResult(code, slow);
  setTimeout(() => finishCode(code, { ok: true, name: "Maya", screenId: "s" }), 60);
  assert.equal((await waiting).name, "Maya");
  assert.ok(performance.now() - asked < slow / 2);
  assert.equal((await awaitResult(code, slow)).ok, true, "a scan before the question counts too");
  assert.equal(await awaitResult((await issueCode({})).code, 50), null);
});

test("names are cleaned and bad input is refused", async () => {
  const boss = await owner();
  assert.equal((await boss.ok("people.save", person({ name: "  Ma\u202Eya \u0000 B " }))).name, "Ma ya B");
  for (const bad of [{ name: "" }, { name: { a: 1 } }, { email: "x" }, { groups: ["nope"] }, { from: "2026-02-31" }, { from: "2026-05-02", until: "2026-05-01" }, { status: "root" }, { id: "../../x" }]) {
    assert.ok([400, 404].includes((await boss.admin("people.save", person(bad))).status), JSON.stringify(bad));
  }
});

test("an import goes in whole or not at all", async () => {
  const boss = await owner();
  await boss.ok("groups.save", { name: "Staff" });
  const { error } = await boss.admin("people.import", { rows: [{ name: "A", groups: "Staff" }, { name: "" }] });
  assert.deepEqual([error.row, error.field], [2, "name"]);
  assert.equal((await boss.ok("people.list")).people.length, 0);
  assert.equal((await boss.ok("people.import", { rows: [{ name: "A", groups: "Staff" }, { name: "B", ref: "7" }] })).count, 2);
  assert.equal((await boss.ok("people.list")).people.length, 2);
});

test("designs that a scanner cannot read are refused", async () => {
  const boss = await owner();
  const design = { name: "Brand", shape: "Cloud", motion: "Wave", speed: 1, colors: { start: "#6d4fd8", end: "#a2389b", background: "#ffffff" } };
  const saved = await boss.ok("designs.save", design);
  assert.equal((await boss.admin("designs.save", { ...design, colors: { ...design.colors, start: "#eeeeee" } })).error.reason, "low_contrast");
  assert.equal((await boss.admin("designs.save", { ...design, colors: { ...design.colors, start: "red;}" } })).status, 400);
  const screen = await boss.ok("screens.save", { name: "Front", site: "North", status: "active", designId: saved.id });
  const display = await screenFor(boss, screen.id);
  assert.equal((await display.access("door.code")).data.design.colors.start, "#6d4fd8");
  await boss.ok("designs.delete", { id: saved.id });
  assert.equal((await display.access("door.code")).data.design.colors.start, "#33a5ef", "falls back to the default");
});

test("the decision: rules, days, hours past midnight and validity", () => {
  const zone = "Asia/Jerusalem", settings = { zone, lockdown: false };
  const screen = { id: "s", site: "North", status: "active" }, maya = { id: "p", status: "active", groups: ["g"], from: "", until: "" };
  const rule = { name: "Night", enabled: true, who: { all: false, people: [], groups: ["g"] }, where: { all: false, sites: ["North"], screens: [] }, days: [0], from: "22:00", to: "05:00" }; // Sunday night
  const at = (day, hour, change = {}) => decide({ person: maya, screen, rules: [rule], settings, at: moment(day, hour * 60, zone), ...change }).reason;
  assert.equal(at("2026-12-20", 23), "allowed");
  assert.equal(at("2026-12-21", 4), "allowed", "Monday 04:00 belongs to Sunday's window");
  assert.equal(at("2026-12-21", 5), "wrong_time");
  assert.equal(at("2026-12-20", 4), "wrong_time");
  assert.equal(at("2026-12-20", 23, { rules: [] }), "no_rule");
  assert.equal(at("2026-12-20", 23, { rules: [{ ...rule, enabled: false }] }), "no_rule");
  assert.equal(at("2026-12-20", 23, { settings: { zone, lockdown: true } }), "lockdown");
  assert.equal(at("2026-12-20", 23, { person: { ...maya, until: "2026-12-19" } }), "ended");
  assert.equal(at("2026-12-20", 23, { person: { ...maya, from: "2026-12-21" } }), "not_started");
  assert.equal(at("2026-12-20", 23, { person: { ...maya, status: "suspended" } }), "person_suspended");
  assert.equal(at("2026-12-20", 23, { screen: { ...screen, status: "disabled" } }), "screen_disabled");
  assert.equal(new Date(moment("2026-07-01", 0, zone)).toISOString(), "2026-06-30T21:00:00.000Z", "summer time");
});

test("a scan at the door: refused without a rule, allowed with one, once", async () => {
  const { boss, maya, display, phone } = await door();
  const next = async () => (await display.access("door.code")).data.code;
  assert.deepEqual((await phone.scan(await next())).data, { ok: false, reason: "no_rule", screen: "Front" });
  await boss.ok("rules.save", { name: "Maya", ...ALWAYS, who: { all: false, groups: [], people: [maya.id] }, where: EVERYWHERE });
  const { code, version } = (await display.access("door.code")).data;
  assert.equal((await display.access("door.status", { code, version })).data.state, "waiting");
  const scans = await Promise.all(Array.from({ length: 6 }, () => phone.scan(code)));
  assert.equal(scans.filter(({ data }) => data.ok).length, 1, "one of six scans at the same moment");
  assert.deepEqual((await display.access("door.status", { code })).data, { state: "used", ok: true, name: "Maya" });
  assert.equal((await phone.scan(code)).data.reason, "already_used");
  assert.equal((await phone.scan("0".repeat(16))).data.reason, "unknown");
  const { items } = await boss.ok("activity.list", { result: "ok" });
  assert.deepEqual(items.map(({ person: name, screen }) => [name, screen]), [["Maya", "Front"]]);
  const { days, totals } = await boss.ok("overview");
  assert.equal(days.at(-1).ok, 1);
  assert.equal(totals.online, 1);
});

test("the time a code lasts: for all screens, for one, and enforced by the server", async () => {
  const { boss, screen, display, phone } = await door();
  const ask = async () => (await display.access("door.code")).data;
  const lasts = async code => (JSON.parse(await one("GET", `code:${code}`)).expiresAt - Date.now()) / 1000;
  const general = { org: "Gym", zone: "Asia/Jerusalem", requireMfa: false, retentionDays: 90 };
  const first = await ask();
  assert.equal(first.seconds, 20);
  assert.ok(Math.abs(await lasts(first.code) - 23) < 1);
  await boss.ok("settings.save", { ...general, codeSeconds: 60 });
  assert.equal((await display.access("door.status", first)).data.state, "changed", "the screen learns of it at once");
  assert.equal((await phone.scan(first.code)).data.reason, "unknown", "and the code it showed is withdrawn");
  const { rev } = (await boss.ok("screens.list")).screens[0];
  const save = codeSeconds => boss.admin("screens.save", { id: screen.id, rev, name: "Front", site: "North", status: "active", codeSeconds });
  assert.equal((await ask()).seconds, 60);
  for (const bad of [9, 301, 20.5, "30", NaN]) assert.equal((await save(bad)).error.field, "codeSeconds");
  assert.equal((await save(10)).status, 200);
  const own = await ask();
  assert.equal(own.seconds, 10);
  assert.ok(Math.abs(await lasts(own.code) - 13) < 1);
  assert.equal((await boss.admin("settings.save", { ...general, codeSeconds: 5 })).error.reason, "out_of_range");
});

test("a stranger's signature opens nothing and does not burn the code", async () => {
  const { boss, maya, display, phone } = await door();
  await boss.ok("rules.save", { name: "All", ...ALWAYS, who: { all: true, groups: [], people: [] }, where: EVERYWHERE });
  const { code } = (await display.access("door.code")).data;
  assert.equal((await phone.scan(code, phone.sign("0".repeat(16)))).error.code, "unknown_device");
  assert.equal((await phone.scan(code)).data.ok, true);
  const newer = await phoneFor(boss, maya.id);
  const second = (await display.access("door.code")).data.code;
  assert.equal((await phone.scan(second)).error.code, "unknown_device", "a new phone replaces the old one");
  assert.equal((await newer.scan(second)).data.ok, true);
  await boss.ok("people.revoke", { id: maya.id });
  assert.equal((await newer.scan((await display.access("door.code")).data.code)).error.code, "unknown_device");
});

test("lockdown and unpairing stop a door at once", async () => {
  const { boss, screen, display, phone } = await door();
  await boss.ok("rules.save", { name: "All", ...ALWAYS, who: { all: true, groups: [], people: [] }, where: EVERYWHERE });
  const { code } = (await display.access("door.code")).data;
  await boss.ok("lockdown", { on: true });
  assert.equal((await phone.scan(code)).data.reason, "lockdown", "also a code that was already on the screen");
  assert.equal((await display.access("door.code")).data.closed, "lockdown");
  await boss.ok("lockdown", { on: false });
  assert.ok((await display.access("door.code")).data.code);
  await boss.ok("screens.unpair", { id: screen.id });
  assert.equal((await display.access("door.code")).error.code, "not_paired");
});

test("deleting a person or a group takes it out of the rules", async () => {
  const boss = await owner();
  const group = await boss.ok("groups.save", { name: "Staff" });
  const maya = await boss.ok("people.save", person({ groups: [group.id] }));
  await boss.ok("rules.save", { name: "R", ...ALWAYS, who: { all: false, groups: [group.id], people: [maya.id] }, where: EVERYWHERE });
  await boss.ok("groups.delete", { id: group.id });
  await boss.ok("people.delete", { id: maya.id });
  assert.deepEqual((await boss.ok("rules.list")).rules[0].who, { all: false, groups: [], people: [] });
});

test("there is always an owner", async () => {
  const boss = await owner();
  const second = await member(boss, "owner", "second@example.com");
  const { admins } = await boss.ok("team.list");
  const [dana, other] = ["admin", "second@example.com"].map(email => admins.find(admin => admin.email === email));
  const answers = await Promise.all([boss.admin("team.delete", { id: other.id }), second.admin("team.delete", { id: dana.id })]);
  assert.ok(answers.some(({ status }) => status === 200));
  assert.ok((await one("HLEN", "admins")) >= 1);
});

// ---- external API ----

async function rest(handler, method, { key, body, query = "" } = {}) {
  const res = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(text) { this.body = JSON.parse(text); } };
  await handler({ method, url: `/api/v1/x${query}`, body, headers: { authorization: key && `Bearer ${key}` }, socket: { remoteAddress: "10.1.1.1" } }, res);
  return { status: res.statusCode, ...res.body };
}

test("external API: keys, scopes, making and verifying codes", async () => {
  const { boss, screen, maya, display } = await door();
  const { key } = await boss.ok("keys.create", { name: "App", scopes: ["codes.create", "codes.verify"], days: 30 });
  assert.equal((await rest(codes, "POST", { body: {} })).status, 401);
  assert.equal((await rest(codes, "POST", { key: key.slice(0, -1) + (key.endsWith("A") ? "B" : "A"), body: {} })).status, 401);
  assert.equal((await rest(peopleApi, "GET", { key })).error.code, "missing_scope");
  assert.equal((await rest(codes, "DELETE", { key })).status, 405);

  const made = await rest(codes, "POST", { key, body: { reference: "order 17", ttl: 60 } });
  assert.match(made.payload, /^SP:[0-9a-f]{16}$/);
  assert.equal((await rest(codes, "GET", { key, query: `?code=${made.code}` })).state, "waiting");
  assert.deepEqual(await rest(verify, "POST", { key, body: { code: made.payload } }), { status: 200, ok: true, reason: "genuine", reference: "order 17", screen: null });
  assert.equal((await rest(verify, "POST", { key, body: { code: made.payload } })).reason, "already_used");
  assert.equal((await rest(codes, "GET", { key, query: `?code=${made.code}` })).state, "used");

  const { code } = (await display.access("door.code")).data;
  assert.equal((await rest(verify, "POST", { key, body: { code, ref: "missing" } })).status, 404);
  assert.equal((await rest(verify, "POST", { key, body: { code, personId: maya.id } })).reason, "no_rule");
  await boss.ok("rules.save", { name: "All", ...ALWAYS, who: { all: true, groups: [], people: [] }, where: EVERYWHERE });
  const next = (await display.access("door.code")).data.code;
  assert.deepEqual((await rest(verify, "POST", { key, body: { code: next, personId: maya.id } })).screen, { id: screen.id, name: "Front", site: "North" });
  assert.deepEqual((await display.access("door.status", { code: next })).data, { state: "used", ok: true, name: "Maya" });

  const bare = (await display.access("door.code")).data.code;
  assert.equal((await rest(verify, "POST", { key, body: { code: bare } })).ok, true);
  assert.equal((await display.access("door.status", { code: bare })).data.ok, false, "recognising a door's code does not open the door");

  const { keys } = await boss.ok("keys.list");
  assert.ok(!JSON.stringify(keys).includes("hash"));
  await boss.ok("keys.delete", { id: keys[0].id });
  assert.equal((await rest(codes, "POST", { key, body: {} })).status, 401);
});

test("external API: people are matched by the other system's reference", async () => {
  const boss = await owner();
  const { key } = await boss.ok("keys.create", { name: "CRM", scopes: ["people.read", "people.write", "entries.read"], days: 30 });
  const first = await rest(peopleApi, "POST", { key, body: { ref: "M-1", name: "Maya" } });
  const second = await rest(peopleApi, "POST", { key, body: { ref: "M-1", status: "suspended" } });
  assert.deepEqual([second.id, second.name, second.status], [first.id, "Maya", "suspended"]);
  assert.equal((await rest(peopleApi, "GET", { key, query: "?ref=M-1" })).people.length, 1);
  assert.deepEqual((await rest(entriesApi, "GET", { key })).entries, []);
  assert.ok((await boss.ok("audit.list")).items.some(({ name }) => name === "API: CRM"));
});

test("a deployment without a database refuses everything", async () => {
  const { REDIS_SOCKET } = process.env;
  process.env.VERCEL = "1";
  delete process.env.REDIS_SOCKET;
  try {
    const { status, error } = await new Browser().admin("auth.state");
    assert.equal(status, 503);
    assert.ok(error.needs.includes("Redis"));
    assert.equal((await rest(codes, "POST", { key: "x", body: {} })).status, 503);
  } finally {
    delete process.env.VERCEL;
    if (REDIS_SOCKET) process.env.REDIS_SOCKET = REDIS_SOCKET;
  }
});

test("authenticator codes match RFC 6238", () => {
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"; // "12345678901234567890"
  for (const [time, code] of [[59, "287082"], [1111111109, "081804"], [2000000000, "279037"]]) assert.equal(totpCode(secret, Math.floor(time / 30)), code);
  const mine = newTotpSecret(), step = Math.floor(Date.now() / 30000);
  assert.equal(matchTotp(mine, totpCode(mine, step), step), null, "a used step is refused");
});
