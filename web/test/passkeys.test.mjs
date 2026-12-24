// Passkeys, with a device made of node:crypto. See dashboard.mjs.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { Browser, PASSWORD, one, owner, totpCode } from "./dashboard.mjs";

const hash = data => crypto.createHash("sha256").update(data).digest();

/** Signs what a browser at `origin` would give it. */
class Device {
  constructor(type = "ec") {
    this.keys = type === "ec" ? crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }) : crypto.generateKeyPairSync("rsa", { modulusLength: type });
    this.id = crypto.randomBytes(16);
    this.count = 0;
  }
  data(type, { challenge, rpId }, { origin = "https://qr.test", rp = rpId, flags = 5, said = {} } = {}) {
    const count = Buffer.alloc(4);
    count.writeUInt32BE(this.count);
    return { client: Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false, ...said })), auth: Buffer.concat([hash(rp), Buffer.of(flags | (type === "webauthn.create" ? 64 : 0)), count]) };
  }
  create(begun, change) {
    const { client, auth } = this.data("webauthn.create", begun, change);
    const authData = Buffer.concat([auth, Buffer.alloc(16), Buffer.of(0, this.id.length), this.id, Buffer.from("a0", "hex")]);
    return { name: "Laptop", id: this.id.toString("base64url"), clientData: client.toString("base64url"), authData: authData.toString("base64url"), publicKey: this.keys.publicKey.export({ format: "der", type: "spki" }).toString("base64url") };
  }
  get(begun, change) {
    const { client, auth } = this.data("webauthn.get", begun, change);
    return { id: this.id.toString("base64url"), clientData: client.toString("base64url"), authData: auth.toString("base64url"), signature: crypto.sign("sha256", Buffer.concat([auth, hash(client)]), this.keys.privateKey).toString("base64url") };
  }
}
const add = async (boss, device, change) => boss.admin("me.passkeyAdd", device.create(await boss.ok("me.passkeyBegin"), change));
const enter = async (browser, device, change) => browser.admin("auth.passkey", device.get(await browser.ok("auth.passkeyBegin"), change));

test("a passkey signs in by itself, on elliptic curve and RSA devices", async () => {
  const boss = await owner({ mfa: true });
  for (const device of [new Device(), new Device(2048)]) {
    assert.equal((await add(boss, device)).error, undefined);
    const laptop = new Browser();
    assert.equal((await enter(laptop, device)).error, undefined);
    assert.equal((await laptop.ok("auth.state")).stage, "in");
  }
  const { passkeys } = await boss.ok("me.passkeys");
  assert.equal(passkeys.length, 2);
  assert.ok(!JSON.stringify(passkeys).includes("publicKey"));
  assert.equal((await boss.ok("team.list")).admins[0].passkeys, 2);
});

test("a passkey is refused for another site, without the person, twice, or when signed by another key", async () => {
  const boss = await owner({ mfa: true }), device = new Device();
  await add(boss, device);
  const thief = new Browser();
  const changes = { "a look-alike site": { origin: "https://qr-test.example" }, "its server": { rp: "qr-test.example" }, "nobody touched it": { flags: 4 }, "no finger, face or PIN": { flags: 1 }, "inside a frame of another site": { said: { crossOrigin: true } }, "an answer to adding one": { said: { type: "webauthn.create" } }, "a challenge we did not make": { said: { challenge: "A".repeat(43) } } };
  for (const [why, change] of Object.entries(changes)) assert.equal((await enter(thief, device, change)).error.code, "bad_passkey", why);
  const answer = device.get(await thief.ok("auth.passkeyBegin"));
  const other = Object.assign(new Device(), { id: device.id });
  assert.equal((await enter(thief, other)).error.code, "bad_passkey", "another key with the same id");
  assert.equal((await enter(thief, new Device())).error.code, "bad_passkey", "unknown");
  for (const broken of [{}, { ...answer, authData: "AAAA" }, { ...answer, clientData: "e30" }, { ...answer, signature: 7 }]) assert.equal((await thief.admin("auth.passkey", broken)).error.code, "bad_passkey");
  const good = device.get(await thief.ok("auth.passkeyBegin"));
  assert.equal((await thief.admin("auth.passkey", good)).error, undefined);
  assert.equal((await new Browser().admin("auth.passkey", good)).error.code, "bad_passkey", "the same answer again");
});

test("a copied passkey is noticed by its counter", async () => {
  const boss = await owner({ mfa: true }), device = new Device();
  device.count = 5;
  await add(boss, device);
  device.count = 9;
  assert.equal((await enter(new Browser(), device)).error, undefined);
  device.count = 7;
  assert.equal((await enter(new Browser(), device)).error.code, "bad_passkey");
  assert.ok((await one("LRANGE", "outbox", 0, -1)).some(line => line.includes("copied")));
});

test("a password reset also removes a passkey that someone else may have added", async () => {
  const boss = await owner({ mfa: true }), device = new Device();
  const { token } = await boss.ok("team.invite", { email: "o@example.com", name: "O", role: "owner" });
  const second = new Browser();
  await second.ok("auth.accept", { token, name: "O", password: PASSWORD });
  const { secret } = await second.ok("me.mfaBegin");
  await second.ok("me.mfaEnable", { code: totpCode(secret, Math.floor(Date.now() / 30000)) });
  await add(second, device);
  assert.equal((await enter(new Browser(), device)).error, undefined);
  const { id } = (await boss.ok("team.list")).admins.find(({ email }) => email === "o@example.com");
  const reset = await boss.ok("team.reset", { id, clearMfa: false });
  await new Browser().ok("auth.accept", { token: reset.token, password: "another-long-secret" });
  assert.equal((await enter(new Browser(), device)).error.code, "bad_passkey");
});

test("passkeys are added by their owner only, on top of two-step verification, and go with it", async () => {
  const plain = await owner({ mfa: true });
  const stranger = new Browser(), device = new Device();
  assert.equal((await stranger.admin("me.passkeyBegin")).error.code, "signed_out");
  for (const change of [{ origin: "https://evil.test" }, { flags: 1 }]) assert.equal((await add(plain, device, change)).error.code, "bad_passkey");
  assert.equal((await add(plain, new Device(1024))).error.code, "bad_passkey", "a weak key");
  const signIn = device.create(await stranger.ok("auth.passkeyBegin"));
  assert.equal((await plain.admin("me.passkeyAdd", signIn)).error.code, "bad_passkey", "a challenge for signing in does not add one");
  assert.equal((await add(plain, device)).error, undefined);
  assert.equal((await add(plain, device)).error.code, "conflict", "once per device");
  await plain.ok("me.passkeyRemove", { id: device.id.toString("base64url") });
  assert.equal((await enter(new Browser(), device)).error.code, "bad_passkey", "removed");
  await add(plain, device);
  await plain.ok("me.mfaDisable", { password: PASSWORD });
  assert.equal((await enter(new Browser(), device)).error.code, "bad_passkey", "gone with two-step verification");
  assert.equal((await plain.admin("me.passkeyBegin")).error.code, "mfa_first");
});
