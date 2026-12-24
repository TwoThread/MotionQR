// What the dashboard's tests share: a browser, an owner, a door and a phone.
// Runs in memory, or against a real Redis, which it EMPTIES before each test,
// when TEST_REDIS_SOCKET names the socket of a throwaway one. Then run the
// files one after the other: node --test --test-concurrency=1
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, beforeEach } from "node:test";

process.env.ADMIN_SECRET = "test-secret-that-is-long-enough-12345";
if (process.env.TEST_REDIS_SOCKET) process.env.REDIS_SOCKET = process.env.TEST_REDIS_SOCKET;

export const { default: admin } = await import("../api/admin.js");
export const { default: access } = await import("../api/access.js");
export const { default: codes } = await import("../api/v1/codes.js");
export const { default: verify } = await import("../api/v1/verify.js");
export const { default: peopleApi } = await import("../api/v1/people.js");
export const { default: entriesApi } = await import("../api/v1/entries.js");
export const { awaitResult, finishCode, issueCode } = await import("../api/_admin/codes.js");
export const { clearMemory, one } = await import("../api/_admin/redis.js");
export const { disconnect, transaction } = await import("../api/_admin/socket.js");
export const { matchTotp, newTotpSecret, totpCode } = await import("../api/_admin/crypto.js");
export const { decide } = await import("../api/_admin/policy.js");
export const { moment } = await import("../api/_admin/time.js");
export const { PALETTES, SHAPES } = await import("../space/art.js");

export const flush = async () => {
  if (process.env.REDIS_SOCKET) await transaction(process.env.REDIS_SOCKET, [["FLUSHALL"]]);
  else clearMemory();
};
after(disconnect);
beforeEach(flush);

/** A browser: keeps cookies and sends what a page of our own would. */
export class Browser {
  cookies = {};
  address = "10.0.0.1";
  async send(handler, op, input = {}, headers = {}, method = "POST") {
    const res = { headers: {}, getHeader(name) { return this.headers[name]; }, setHeader(name, value) { this.headers[name] = value; }, end(text) { this.body = JSON.parse(text); } };
    const cookie = Object.entries(this.cookies).map(pair => pair.join("=")).join("; ");
    await handler({
      method, url: "/api", body: { op, input }, socket: { remoteAddress: this.address },
      headers: { host: "qr.test", origin: "https://qr.test", "x-mq": "1", "content-type": "application/json", cookie, ...headers },
    }, res);
    this.setCookie = res.headers["Set-Cookie"];
    for (const line of this.setCookie ?? []) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line);
      this.cookies[name] = value;
    }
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

export const PASSWORD = "correct-horse-battery";
/** Visit an empty dashboard and return the passwords it writes to the log. */
export async function firstVisit(visits = 1) {
  const log = console.log, lines = [];
  console.log = line => lines.push(line);
  try {
    await Promise.all(Array.from({ length: visits }, () => new Browser().ok("auth.state")));
  } finally {
    console.log = log;
  }
  return lines.map(line => /Password: (\S+)/.exec(line)[1]);
}
export async function owner({ mfa = false } = {}) {
  const me = new Browser(), [password] = await firstVisit();
  await me.ok("auth.login", { email: "admin", password });
  await me.ok("me.firstPassword", { name: "Dana Owner", password: PASSWORD });
  const { secret } = await me.ok("me.mfaBegin");
  const { codes: recovery } = await me.ok("me.mfaEnable", { code: totpCode(secret, Math.floor(Date.now() / 30000)) });
  if (!mfa) await me.ok("settings.save", { org: "Gym", zone: "Asia/Jerusalem", requireMfa: false, retentionDays: 90, codeSeconds: 20 });
  return Object.assign(me, { secret, recovery });
}
export async function member(boss, role, email = `${role}@example.com`) {
  const { token } = await boss.ok("team.invite", { email, name: role, role });
  const them = new Browser();
  await them.ok("auth.accept", { token, name: role, password: PASSWORD });
  return them;
}
export const ALWAYS = { days: [0, 1, 2, 3, 4, 5, 6], from: "00:00", to: "24:00", enabled: true };
export const EVERYWHERE = { all: true, sites: [], screens: [] };
export const person = (extra = {}) => ({ name: "Maya", status: "active", groups: [], ...extra });

export async function phoneFor(boss, id) {
  const { token } = await boss.ok("people.invite", { id });
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const phone = new Browser();
  const { data, error } = await phone.access("pass.enroll", { token, publicKey: publicKey.export({ format: "jwk" }) });
  assert.equal(error, undefined);
  phone.sign = code => crypto.sign("sha256", Buffer.from(`mq-enter:${data.deviceId}:${code}`), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
  phone.scan = (code, signature = phone.sign(code)) => phone.access("pass.enter", { deviceId: data.deviceId, code, signature });
  return phone;
}
export async function screenFor(boss, id) {
  const { token } = await boss.ok("screens.pair", { id });
  const display = new Browser();
  assert.equal((await display.access("door.pair", { token })).status, 200);
  assert.equal((await new Browser().access("door.pair", { token })).error.code, "link_expired");
  return display;
}
export async function door() {
  const boss = await owner();
  const screen = await boss.ok("screens.save", { name: "Front", site: "North", status: "active" });
  const maya = await boss.ok("people.save", person());
  return { boss, screen, maya, display: await screenFor(boss, screen.id), phone: await phoneFor(boss, maya.id) };
}

export async function rest(handler, method, { key, body, query = "" } = {}) {
  const res = { headers: {}, getHeader(name) { return this.headers[name]; }, setHeader(name, value) { this.headers[name] = value; }, end(text) { this.body = JSON.parse(text); } };
  await handler({ method, url: `/api/v1/x${query}`, body, headers: { authorization: key && `Bearer ${key}` }, socket: { remoteAddress: "10.1.1.1" } }, res);
  return { status: res.statusCode, ...res.body };
}
