// The artwork carries an ID only. The encrypted note stays on this origin
// in the browser that created it. No scan, note or password goes to the API.
const utf8 = new TextEncoder();

async function noteKey(secret, salt) {
  const material = await crypto.subtle.importKey("raw", utf8.encode(secret), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: 600000 }, material,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]
  );
}

export async function seal(id, message, secret) {
  if (secret.trim().length < 12) throw new Error("Choose a passphrase of at least 12 characters.");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await noteKey(secret, salt);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8.encode(id) }, key, utf8.encode(message));
  return { iv: [...iv], salt: [...salt], ciphertext: [...new Uint8Array(data)] };
}

export async function unseal(id, record, secret) {
  const key = await noteKey(secret, new Uint8Array(record.salt));
  const data = await crypto.subtle.decrypt({
    name: "AES-GCM", iv: new Uint8Array(record.iv), additionalData: utf8.encode(id)
  }, key, new Uint8Array(record.ciphertext));
  return new TextDecoder().decode(data);
}
