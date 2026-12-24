// The door side: screens that show codes and phones that scan them.
//
// A screen is a browser holding a secret cookie from its pairing link. A phone
// holds a private key that cannot be exported; its scan is a signature over
// the code, and the code itself is single-use, so a scan cannot be replayed.
import { checkSignature, newId, newToken, readPublicKey, sha256 } from "./_admin/crypto.js";
import { audit, exclusive, get, need, put, remove, settings } from "./_admin/data.js";
import { awaitResult, dropCode, issueCode, readCode } from "./_admin/codes.js";
import { enter } from "./_admin/entry.js";
import { Refusal, invalid } from "./_admin/errors.js";
import { cookie, endpoint, limit, setCookie } from "./_admin/http.js";
import { designOf } from "./_admin/ops.js";
import { takeLink } from "./_admin/auth.js";
import { one } from "./_admin/redis.js";

const COOKIE = "__Host-mqdoor", YEAR = 365 * 86400;
const MAX_WAIT_MS = 10000;
const GRACE_S = 3; // for a scan that is under way when the screen moves on to the next code

async function screenOf(req) {
  const [id, key] = (cookie(req, COOKIE) ?? "").split(".");
  const screen = id && key ? await get("screens", id) : null;
  if (!screen?.keyHash || screen.keyHash !== sha256(key)) throw new Refusal(401, "not_paired");
  return screen;
}

/** All that a screen shows apart from the code. `version` changes with any of it. */
async function faceOf(screen) {
  const [{ org, lockdown, codeSeconds }, design] = await Promise.all([settings(), designOf(screen)]);
  const { shape, motion, speed, colors, title, subtitle } = design;
  const closed = lockdown ? "lockdown" : screen.status === "active" ? null : "disabled";
  const face = { org, name: screen.name, seconds: screen.codeSeconds ?? codeSeconds, closed, design: { shape, motion, speed, colors, title, subtitle } };
  return { ...face, version: sha256(JSON.stringify(face)).slice(0, 12) };
}
const sawScreen = screen => one("SET", `seen:${screen.id}`, Date.now(), "EX", 86400);

const OPS = {
  async "door.pair"({ input, ip, net, res }) {
    await limit(`link:${net}`, 30, 900);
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
    await sawScreen(screen);
    const face = await faceOf(screen);
    if (face.closed) return face;
    const { code, expiresIn } = await issueCode({ screenId: screen.id, ttl: face.seconds + GRACE_S });
    return { ...face, code, expiresIn }; // expiresIn: for displays that still run the page from before `seconds`
  },

  /** What became of the code on this screen: used, waiting, or changed when the screen should ask for another. */
  async "door.status"({ req, input }) {
    const screen = await screenOf(req);
    const code = readCode(input.code);
    if (!code) throw invalid("code");
    const wait = Number.isFinite(input.wait) ? Math.min(MAX_WAIT_MS, Math.max(0, input.wait)) : 0;
    const result = await awaitResult(code, wait);
    if (result?.screenId === screen.id) return { state: "used", ok: result.ok, name: result.name };
    // Codes can last minutes. Someone may have changed or closed the screen since.
    await sawScreen(screen);
    if (!input.version || (await faceOf(await screenOf(req))).version === input.version) return { state: "waiting" };
    await dropCode(code, screen.id);
    return { state: "changed" };
  },

  async "pass.enroll"({ input, ip, net }) {
    await limit(`link:${net}`, 30, 900);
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

  async "pass.enter"({ input, net }) {
    await limit(`pass-ip:${net}`, 300, 60); // many phones can share one network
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
