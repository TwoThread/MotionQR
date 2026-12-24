// Attacks on the dashboard and what is left of them. See dashboard.mjs.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { networkOf } from "../api/_admin/http.js";
import { withinNetworks } from "../api/_admin/validate.js";
import { Browser, PASSWORD, member, one, owner, peopleApi, person, rest } from "./dashboard.mjs";

const told = async words => (await one("LRANGE", "outbox", 0, -1)).filter(line => line.includes(words)).length;
const sessionKey = browser => `session:${crypto.createHash("sha256").update(browser.cookies["__Host-mqadmin"]).digest("base64url")}`;
const guess = async address => {
  const thief = new Browser();
  thief.address = address;
  return (await thief.admin("auth.login", { email: "admin", password: "x" })).error.code;
};

test("a flood of guesses does not lock out the browser that signed in before", async () => {
  const boss = await owner();
  const answers = [];
  for (let i = 0; i < 61; i++) answers.push(await guess(`10.7.${i}.1`));
  assert.equal(answers.at(-1), "rate_limited", "guesses from everywhere are counted together");
  assert.equal((await new Browser().admin("auth.login", { email: "admin", password: PASSWORD })).status, 429);
  assert.equal(await told("Many failed"), 1, "one message for the flood");
  await boss.ok("auth.logout");
  await boss.ok("auth.login", { email: "admin", password: PASSWORD });
  const wrong = [];
  for (let i = 0; i < 9; i++) wrong.push((await boss.admin("auth.login", { email: "admin", password: "x" })).error.code);
  assert.deepEqual(wrong.slice(-2), ["bad_login", "rate_limited"], "it has a limit of its own");
});

test("one IPv6 network counts as one caller", async () => {
  assert.equal(networkOf("2001:db8:1:2:aaaa::1"), networkOf("2001:db8:1:2:bbbb:1:2:3"));
  assert.notEqual(networkOf("2001:db8:1:2::1"), networkOf("2001:db8:1:3::1"));
  assert.deepEqual(["10.1.2.3", "::ffff:10.1.2.3", "::1", "2001:DB8::", "local"].map(networkOf), ["10.1.2.3", "10.1.2.3", "0:0:0:0::/64", "2001:db8:0:0::/64", "local"]);
  await owner();
  const answers = [];
  for (let i = 1; i < 10; i++) answers.push(await guess(`2001:db8:1:2::${i}`));
  assert.deepEqual(answers.slice(-2), ["bad_login", "rate_limited"]);
});

test("a sign-in from a new browser is told once, without names or addresses", async () => {
  const boss = await owner({ mfa: true }), laptop = new Browser();
  await one("DEL", "outbox");
  for (const code of boss.recovery.slice(0, 2)) {
    await laptop.ok("auth.login", { email: "admin", password: PASSWORD });
    await laptop.ok("auth.verify", { code });
    assert.equal(await told("new browser"), 1);
  }
  const text = (await one("LRANGE", "outbox", 0, -1)).join();
  assert.ok(text.includes("recovery code") && !/Dana|10\.0\.0\.1/.test(text), text);
});

test("codes cannot be tried all day by someone who has the password", async () => {
  await owner({ mfa: true });
  const thief = new Browser();
  const answers = [], { id } = JSON.parse((await one("HVALS", "admins"))[0]);
  await thief.ok("auth.login", { email: "admin", password: PASSWORD });
  for (let i = 0; i < 31; i++) {
    if (i % 10 === 0) await one("DEL", `rate:mfa:${id}:new`); // a quarter of an hour later
    answers.push((await thief.admin("auth.verify", { code: "000000" })).status);
  }
  assert.deepEqual(answers.slice(-2), [400, 429]);
});

test("a signed-out session does not come back through a request that was under way", async () => {
  const boss = await owner(), key = sessionKey(boss), copy = new Browser();
  copy.cookies = { ...boss.cookies };
  await one("SET", key, JSON.stringify({ ...JSON.parse(await one("GET", key)), seen: 0 }), "EX", 60);
  const listing = () => copy.admin("people.list");
  await Promise.all([listing(), listing(), boss.ok("auth.logout"), listing(), listing()]);
  assert.equal(await one("GET", key), null);
});

test("links end with what they were made for", async () => {
  const boss = await owner();
  const maya = await boss.ok("people.save", person()), screen = await boss.ok("screens.save", { name: "Front", site: "North", status: "active" });
  const publicKey = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" });
  const use = async (op, token) => (await new Browser().access(op, { token, publicKey })).error?.code;
  const first = await boss.ok("people.invite", { id: maya.id }), second = await boss.ok("people.invite", { id: maya.id });
  assert.equal(await use("pass.enroll", first.token), "link_expired", "a newer link replaces it");
  assert.equal(await use("pass.enroll", second.token), undefined);
  const third = await boss.ok("people.invite", { id: maya.id });
  await boss.ok("people.revoke", { id: maya.id });
  assert.equal(await use("pass.enroll", third.token), "link_expired", "removing the phone also takes back an open link");
  const pair = await boss.ok("screens.pair", { id: screen.id });
  await boss.ok("screens.unpair", { id: screen.id });
  assert.equal(await use("door.pair", pair.token), "link_expired");
});

test("a link gives no more than its maker could give now", async () => {
  const boss = await owner(), manager = await member(boss, "admin");
  await member(boss, "viewer");
  const find = async role => (await boss.ok("team.list")).admins.find(admin => admin.role === role);
  const open = async token => (await new Browser().admin("auth.link", { token })).error?.code ?? "open";
  const accept = async (token, more) => (await new Browser().admin("auth.accept", { token, password: "another-long-secret", ...more })).error.code;
  const viewer = await find("viewer"), reset = await manager.ok("team.reset", { id: viewer.id, clearMfa: true });
  assert.equal(await open(reset.token), "open");
  await boss.ok("team.save", { id: viewer.id, rev: viewer.rev, role: "owner", status: "active" });
  assert.equal(await open(reset.token), "link_expired", "the account has become an owner since");
  assert.equal(await accept(reset.token), "link_expired");
  const invite = await manager.ok("team.invite", { email: "friend@example.com", name: "F", role: "operator" });
  assert.equal(await open(invite.token), "open");
  await boss.ok("team.delete", { id: (await find("admin")).id });
  assert.equal(await open(invite.token), "link_expired", "whoever invited them is gone");
  assert.equal(await accept(invite.token, { name: "F" }), "link_expired");
});

test("passwords built on a common word are refused", async () => {
  const boss = await owner();
  for (const password of ["MyPassword2024!", "Welcome-123456", "qwertyqwerty99", "Admin!2345678", "aaaabbbbaaaa"]) {
    assert.equal((await boss.admin("me.password", { current: PASSWORD, password })).error?.reason, "weak", password);
  }
  await boss.ok("me.password", { current: PASSWORD, password: "river-lantern-1234" });
});

test("changes to who may enter ask for the password once an hour", async () => {
  const boss = await owner(), key = sessionKey(boss);
  const aged = async minutes => one("SET", key, JSON.stringify({ ...JSON.parse(await one("GET", key)), sudo: Date.now() - minutes * 60e3 }), "EX", 600);
  await aged(30);
  const maya = await boss.ok("people.save", person());
  assert.equal((await boss.admin("keys.create", {})).error.code, "reauth", "accounts and keys: ten minutes");
  await aged(61);
  for (const op of ["people.save", "people.import", "people.invite", "rules.save", "screens.pair"]) assert.equal((await boss.admin(op)).error.code, "reauth", op);
  await boss.ok("people.revoke", { id: maya.id }); // taking access away never waits
  await boss.ok("lockdown", { on: true });
});

test("a key can be held to some addresses", async () => {
  const boss = await owner();
  const form = { name: "Server", scopes: ["people.read"], days: 30 };
  for (const networks of ["x", "10.0.0.1/33", "10.0.0.1/0", "1.2.3", "10.0.0.0/8/8"]) assert.equal((await boss.admin("keys.create", { ...form, networks })).error.field, "networks", networks);
  const from = async networks => rest(peopleApi, "GET", { key: (await boss.ok("keys.create", { ...form, networks })).key }); // comes from 10.1.1.1
  assert.equal((await from("")).status, 200);
  assert.equal((await from("192.0.2.1, 10.0.0.0/8, 2001:db8::/32")).status, 200);
  assert.equal((await from("192.0.2.1 2001:db8::/32")).error.code, "address_not_allowed");
  assert.ok(withinNetworks("2001:db8::7", ["2001:db8::/32"]) && withinNetworks("::ffff:10.0.0.1", ["10.0.0.1"]) && !withinNetworks("local", ["10.0.0.1"]));
});

test("health says which part fails, and nothing else", async () => {
  const { default: health } = await import("../api/health.js");
  const ask = async () => { const res = { setHeader() {}, end(text) { this.body = JSON.parse(text); } }; await health({}, res); return [res.statusCode, res.body]; };
  assert.deepEqual(await ask(), process.env.REDIS_SOCKET ? [503, { ok: false, failing: ["backup"] }] : [200, { ok: true, failing: [] }]);
});

test("the API reads a name whose letters arrive in pieces", async () => {
  const boss = await owner();
  const { key } = await boss.ok("keys.create", { name: "CRM", scopes: ["people.write"], days: 30 });
  const bytes = Buffer.from(JSON.stringify({ ref: "M-1", name: "מאיה" }));
  const req = { method: "POST", url: "/api/v1/people", headers: { authorization: `Bearer ${key}` }, socket: { remoteAddress: "10.1.1.1" }, async *[Symbol.asyncIterator]() { for (const byte of bytes) yield Buffer.of(byte); } };
  let answer;
  await peopleApi(req, { setHeader() {}, end(text) { answer = JSON.parse(text); } });
  assert.equal(answer.name, "מאיה");
});
