// Reserve a versioned 16-byte Orbit payload for verification. The same
// eight-character token is accepted by the existing Nova redemption API.
// A normal random personal ID must stay local, even if it starts with "MQ".
const PREFIX = "MQ:NOV1:";
const TOKEN = /^[A-Za-z0-9_-]{8}$/;

export function verificationId(token) {
  if (typeof token !== "string" || !TOKEN.test(token)) throw new Error("Invalid Nova token");
  return Array.from(PREFIX + token, c => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
}

export function verificationToken(id) {
  if (!/^[a-f0-9]{32}$/.test(id)) return null;
  const value = id.match(/../g).map(pair => String.fromCharCode(parseInt(pair, 16))).join("");
  const token = value.slice(PREFIX.length);
  return value.startsWith(PREFIX) && TOKEN.test(token) ? token : null;
}
