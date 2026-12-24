// Input checks. Each returns the clean value or throws a Refusal naming the field.
import { BlockList, isIP } from "node:net";
import { invalid } from "./errors.js";

// Control characters and direction overrides can make a name look like another.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const ID = /^[A-Za-z0-9_-]{12}$/;

export function text(input, field, { min = 1, max = 80 } = {}) {
  const value = input[field] ?? "";
  if (typeof value !== "string") throw invalid(field);
  const clean = value.replace(HIDDEN, " ").replace(/\s+/g, " ").trim();
  if (clean.length < min) throw invalid(field, "required");
  if (clean.length > max) throw invalid(field, "too_long");
  return clean;
}

export function email(input, field = "email", { optional = false } = {}) {
  const value = text(input, field, { min: optional ? 0 : 1, max: 160 }).toLowerCase();
  if (value && !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(value)) throw invalid(field);
  return value;
}

export function phone(input, field = "phone") {
  const value = text(input, field, { min: 0, max: 24 });
  if (value && !/^\+?[\d\s()-]{6,}$/.test(value)) throw invalid(field);
  return value;
}

export function choice(input, field, options) {
  if (!options.includes(input[field])) throw invalid(field);
  return input[field];
}

export function whole(input, field, { min, max }) {
  const value = input[field];
  if (!Number.isInteger(value)) throw invalid(field);
  if (value < min || value > max) throw invalid(field, "out_of_range");
  return value;
}

export function flag(input, field) {
  if (typeof input[field] !== "boolean") throw invalid(field);
  return input[field];
}

export function id(input, field = "id") {
  if (typeof input[field] !== "string" || !ID.test(input[field])) throw invalid(field);
  return input[field];
}

/** Known ids, without repeats. `known` maps id -> record. */
export function ids(input, field, known, max = 500) {
  const list = input[field] ?? [];
  if (!Array.isArray(list) || list.length > max) throw invalid(field);
  const unique = [...new Set(list)];
  if (!unique.every(value => known.has(value))) throw invalid(field);
  return unique;
}

/** Addresses and networks, such as "203.0.113.7, 2001:db8::/32". */
export function networks(input, field) {
  const list = [...new Set(text(input, field, { min: 0, max: 500 }).split(/[\s,;]+/).filter(Boolean))];
  for (const item of list) {
    const [address, bits, more] = item.split("/"), family = isIP(address);
    const right = family && more === undefined && (bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) >= 1 && Number(bits) <= (family === 4 ? 32 : 128)));
    if (!right || list.length > 20) throw invalid(field);
  }
  return list;
}
export function withinNetworks(ip, list) {
  const plain = ip.replace(/^::ffff:(?=\d+\.)/i, ""), family = version => (version === 4 ? "ipv4" : "ipv6");
  if (!isIP(plain)) return false;
  const allowed = new BlockList();
  for (const item of list) {
    const [address, bits] = item.split("/"), kind = isIP(address);
    allowed.addSubnet(address, Number(bits ?? (kind === 4 ? 32 : 128)), family(kind));
  }
  return allowed.check(plain, family(isIP(plain)));
}

/** A calendar day "YYYY-MM-DD", or "" when it is not set. */
export function day(input, field) {
  const value = input[field] ?? "";
  if (value === "") return "";
  const date = new Date(`${value}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(+date) || date.toISOString().slice(0, 10) !== value) throw invalid(field);
  return value;
}

export function clock(input, field) {
  if (!/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(input[field] ?? "")) throw invalid(field);
  return input[field];
}

const COMMON = /password|passw0rd|qwerty|asdfgh|letmein|welcome|iloveyou|administrator|admin|motion|0123456789|123456789|12345678|1234567|123456|12345|1234/g;

export function password(input, { name = "", email: mail = "" } = {}, field = "password") {
  const value = input[field];
  if (typeof value !== "string" || value.length < 12) throw invalid(field, "too_short");
  if (value.length > 128) throw invalid(field, "too_long");
  const low = value.toLowerCase();
  const own = [mail.split("@")[0], ...name.toLowerCase().split(" ")].filter(part => part.length >= 4);
  // What is left without the usual words and the digits and signs around them must still be long.
  const rest = low.replace(COMMON, "").replace(/^[\W\d_]+|[\W\d_]+$/g, "");
  if (new Set(low).size < 6 || (rest.length < 8 && COMMON.test(low)) || /^(password|qwerty|123456|letmein|admin)/.test(low) || own.some(part => low.includes(part))) {
    throw invalid(field, "weak");
  }
  return value;
}

/** A password as typed at sign-in: only its size is checked. */
export function typed(input, field) {
  const value = input[field];
  if (typeof value !== "string" || !value || value.length > 256) throw invalid(field, "required");
  return value;
}
