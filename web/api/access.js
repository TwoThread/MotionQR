// The door side: screens that show codes and phones that scan them.
//
// A screen is a browser holding a secret cookie from its pairing link. A phone
// holds a private key that cannot be exported; its scan is a signature over
// the code, and the code itself is single-use, so a scan cannot be replayed.
import { checkSignature, newId, newToken, readPublicKey, sha256 } from "./_admin/crypto.js";
import { audit, exclusive, get, need, put, remove, settings } from "./_admin/data.js";
import { CODE_TTL, codeResult, issueCode, readCode } from "./_admin/codes.js";
import { enter } from "./_admin/entry.js";
import { Refusal, invalid } from "./_admin/errors.js";
import { cookie, endpoint, limit, setCookie } from "./_admin/http.js";
import { designOf } from "./_admin/ops.js";
import { takeLink } from "./_admin/auth.js";
import { one } from "./_admin/redis.js";

const COOKIE = "__Host-mqdoor", YEAR = 365 * 86400;

async function screenOf(req) {
  const [id, key] = (cookie(req, COOKIE) ?? "").split(".");
  const screen = id && key ? await get("screens", id) : null;
  if (!screen?.keyHash || screen.keyHash !== sha256(key)) throw new Refusal(401, "not_paired");
  return screen;
}

const OPS = {
  async "door.pair"({ input, ip, res }) {
    await limit(`link:${ip}`, 30, 900);
    const link = await takeLink("pair", input);
    if (!link) throw new Refusal(410, "link_expired");
    const key = newToken();
    await exclusive(async () => {
      const screen = await put("screens", { ...(await need("screens", link.id)), keyHash: sha256(key) });
      await audit({ id: null, name: "" }, "screens.paired", screen.name, "", ip);
    });
    setCookie(res, COOKIE, `${link.id}.${key}`, YEAR);
  },

  /** The next code for this screen, and how to draw it. */
  async "door.code"({ req }) {
    const screen = await screenOf(req);
    await limit(`door:${screen.id}`, 90, 60);
    await one("SET", `seen:${screen.id}`, Date.now(), "EX", 86400);
    const { org, lockdown } = await settings();
    const { shape, motion, speed, colors, title, subtitle } = await designOf(screen);
    const face = { org, name: screen.name, design: { shape, motion, speed, colors, title, subtitle } };
    if (lockdown || screen.status !== "active") return { ...face, closed: lockdown ? "lockdown" : "disabled" };
    const { code, expiresIn } = await issueCode({ screenId: screen.id, ttl: CODE_TTL });
    return { ...face, code, expiresIn };
  },

  async "door.status"({ req, input }) {
    const screen = await screenOf(req);
    const code = readCode(input.code);
    if (!code) throw invalid("code");
    // Every open display asks this all day, so it is a single lookup.
    const result = await codeResult(code);
    return result?.screenId === screen.id ? { state: "used", ok: result.ok, name: result.name } : { state: "waiting" };
  },

  async "pass.enroll"({ input, ip }) {
    await limit(`link:${ip}`, 30, 900);
    const publicKey = readPublicKey(input.publicKey);
    if (!publicKey) throw invalid("publicKey");
    const link = await takeLink("enroll", input);
    if (!link) throw new Refusal(410, "link_expired");
    return exclusive(async () => {
      const person = await need("people", link.id);
      if (person.device) await remove("devices", person.device.id);
      const device = await put("devices", { id: newId(), personId: person.id, publicKey });
      await put("people", { ...person, device: { id: device.id, at: Date.now() } });
      await audit({ id: null, name: person.name }, "people.enrolled", person.name, "", ip);
      return { deviceId: device.id, name: person.name, org: (await settings()).org };
    });
  },

  async "pass.enter"({ input, ip }) {
    await limit(`pass-ip:${ip}`, 300, 60); // many phones can share one address
    const code = readCode(input.code);
    if (!code || typeof input.deviceId !== "string" || typeof input.signature !== "string") throw invalid("code");
    const device = await get("devices", input.deviceId);
    // Check the phone first: a stranger must not be able to burn codes.
    if (!device || !checkSignature(device.publicKey, `mq-enter:${device.id}:${code}`, input.signature)) throw new Refusal(401, "unknown_device");
    await limit(`pass:${device.id}`, 20, 60);
    const { ok, reason, screen } = await enter({ code, person: await get("people", device.personId), settings: await settings() });
    return { ok, reason, screen: screen?.name ?? "" };
  },
};

export default endpoint(ctx => {
  if (!Object.hasOwn(OPS, ctx.op)) throw new Refusal(400, "bad_request");
  return OPS[ctx.op](ctx);
});
