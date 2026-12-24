// Passwords, one-time codes and random tokens. Only node:crypto.
import crypto from "node:crypto";
import { promisify } from "node:util";
import { adminSecret } from "./config.js";
import { Refusal } from "./errors.js";

// Each check takes 64 MB and most of a second. A few run at once and some may
// wait; a flood of sign-ins is turned away instead of using up the server.
const AT_ONCE = 3, MOST_WAITING = 24;
const work = promisify(crypto.scrypt), queue = [];
let running = 0;
async function scrypt(...args) {
  if (running >= AT_ONCE) {
    if (queue.length >= MOST_WAITING) throw new Refusal(503, "overloaded");
    await new Promise(next => queue.push(next)); // the one that ends passes its place on
  } else running++;
  try {
    return await work(...args);
  } finally {
    if (queue.length) queue.shift()();
    else running--;
  }
}

export const newId = () => crypto.randomBytes(9).toString("base64url");
export const newToken = () => crypto.randomBytes(32).toString("base64url");
/** 120 random bits to copy by eye: no 0/o, 1/l/i or capitals. */
export const readablePassword = () =>
  Array.from(crypto.randomBytes(24), byte => "abcdefghjkmnpqrstuvwxyz23456789+"[byte & 31]).join("");
export const sha256 = text => crypto.createHash("sha256").update(text).digest("base64url");
export const same = (a, b) => crypto.timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));

// ---- passwords: scrypt with 64 MB of memory (an OWASP recommended setting) ----

const COST = { N: 2 ** 16, r: 8, p: 2, maxmem: 160 * 1024 * 1024 };

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password.normalize("NFKC"), salt, 32, COST);
  return `${salt.toString("base64url")}.${hash.toString("base64url")}`;
}

/** Always does the full work, also when there is no such account. */
export async function checkPassword(password, stored) {
  const [salt, hash] = (stored ?? `${"A".repeat(22)}.${"A".repeat(43)}`).split(".").map(part => Buffer.from(part, "base64url"));
  const actual = await scrypt(password.normalize("NFKC"), salt, 32, COST);
  return crypto.timingSafeEqual(actual, hash) && stored != null;
}

// ---- secrets kept in the store: AES-256-GCM, bound to their owner ----

const sealingKey = () => Buffer.from(crypto.hkdfSync("sha256", adminSecret(), "motion-qr", "seal", 32));

export function seal(text, owner) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", sealingKey(), iv).setAAD(Buffer.from(owner));
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

export function unseal(sealed, owner) {
  const raw = Buffer.from(sealed, "base64url");
  const decipher = crypto.createDecipheriv("aes-256-gcm", sealingKey(), raw.subarray(0, 12), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(owner)).setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

// ---- authenticator app codes (RFC 6238: SHA-1, 6 digits, 30 seconds) ----

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function newTotpSecret() {
  return Array.from(crypto.randomBytes(32), byte => ALPHABET[byte & 31]).join("");
}

export function totpCode(secret, step) {
  let bits = "";
  for (const char of secret) bits += ALPHABET.indexOf(char).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac("sha1", key).update(counter).digest();
  const at = mac[19] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1e6).padStart(6, "0");
}

/** The time step a code belongs to, or null. Steps up to `after` were used already. */
export function matchTotp(secret, code, after = 0, now = Date.now()) {
  const current = Math.floor(now / 30000);
  for (const step of [current, current - 1, current + 1]) {
    if (step > after && same(totpCode(secret, step), code)) return step;
  }
  return null;
}

export function newRecoveryCodes() {
  return Array.from({ length: 10 }, () => {
    const text = Array.from(crypto.randomBytes(12), byte => ALPHABET[byte & 31]).join("");
    return text.match(/.{4}/g).join("-");
  });
}

// ---- phone keys: ECDSA P-256, the private half never leaves the phone ----

export function readPublicKey(jwk) {
  try {
    const { kty, crv, x, y } = jwk;
    if (kty !== "EC" || crv !== "P-256") return null;
    crypto.createPublicKey({ key: { kty, crv, x, y }, format: "jwk" });
    return { kty, crv, x, y };
  } catch {
    return null;
  }
}

export function checkSignature(jwk, message, signature) {
  try {
    const key = crypto.createPublicKey({ key: jwk, format: "jwk" });
    return crypto.verify("sha256", Buffer.from(message), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
  } catch {
    return false;
  }
}
