// Passkeys (WebAuthn): signing in with the lock of one's own phone or computer.
// The browser signs for this site's address only, so a look-alike site gets
// nothing it could use. A passkey stands for both steps, because the device
// checks the person's finger, face or PIN before it signs.
//
// No attestation is asked for: whoever adds a passkey is already signed in and
// has just given their password, and we do not mind which device it is.
import crypto from "node:crypto";
import { newToken, sha256 } from "./crypto.js";
import { one } from "./redis.js";

const CHALLENGE_S = 300;
const PRESENT = 1, VERIFIED = 4, HAS_KEY = 64;
export const ALGORITHMS = [-7, -257]; // ES256, RS256 (Windows Hello)

const bytes = value => (typeof value === "string" && value.length < 4096 && /^[\w-]+$/.test(value) ? Buffer.from(value, "base64url") : null);
const hash = data => crypto.createHash("sha256").update(data).digest();

/** The site as the browser sees it. checkOrigin has compared it with our host. */
export const siteOf = req => ({ origin: req.headers.origin, id: new URL(req.headers.origin).hostname });

/** A challenge works once, and only for what and whom it was made. */
export async function newChallenge(purpose) {
  const challenge = newToken();
  await one("SET", `challenge:${sha256(challenge)}`, purpose, "EX", CHALLENGE_S);
  return challenge;
}

/** What the browser signed, once everything in it is as it should be. Otherwise null. */
async function readClient({ clientData, authData }, type, purpose, site) {
  const client = bytes(clientData), auth = bytes(authData);
  if (!client || !auth || auth.length < 37) return null;
  let said;
  try {
    said = JSON.parse(client.toString());
  } catch {
    return null;
  }
  if (said?.type !== type || said.origin !== site.origin || said.crossOrigin === true || typeof said.challenge !== "string") return null;
  if ((await one("GETDEL", `challenge:${sha256(said.challenge)}`)) !== purpose) return null;
  const flags = auth[32];
  if (!auth.subarray(0, 32).equals(hash(site.id)) || !(flags & PRESENT) || !(flags & VERIFIED)) return null;
  return { auth, flags, count: auth.readUInt32BE(33), signed: Buffer.concat([auth, hash(client)]) };
}

function readKey(spki) {
  try {
    const key = crypto.createPublicKey({ key: spki, format: "der", type: "spki" }), { namedCurve, modulusLength } = key.asymmetricKeyDetails;
    return (key.asymmetricKeyType === "ec" && namedCurve === "prime256v1") || (key.asymmetricKeyType === "rsa" && modulusLength >= 2048) ? key : null;
  } catch {
    return null;
  }
}

/** The passkey to store for a new credential, or null. */
export async function readNewPasskey(input, purpose, site) {
  const found = await readClient(input, "webauthn.create", purpose, site), spki = bytes(input.publicKey);
  if (!found || !(found.flags & HAS_KEY) || found.auth.length < 55 || !spki || !readKey(spki)) return null;
  const length = found.auth.readUInt16BE(53), id = found.auth.subarray(55, 55 + length);
  if (!length || length > 1023 || id.length !== length || id.toString("base64url") !== input.id) return null;
  return { id: input.id, publicKey: spki.toString("base64url"), count: found.count };
}

/** The signature counter when this passkey signed for us, or null. */
export async function checkPasskey(input, passkey, purpose, site) {
  const found = await readClient(input, "webauthn.get", purpose, site), signature = bytes(input.signature);
  if (!found || !signature || !passkey) return null;
  return crypto.verify("sha256", found.signed, readKey(Buffer.from(passkey.publicKey, "base64url")), signature) ? found.count : null;
}
