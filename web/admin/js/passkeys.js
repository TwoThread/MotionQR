// Asks the browser for a passkey, and sends what it signed to the server.
import { api } from "./api.js";
import { ApiError, send } from "./request.js";

export const hasPasskeys = () => Boolean(globalThis.PublicKeyCredential && navigator.credentials);

const toBytes = text => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), char => char.charCodeAt());
const toText = data => btoa(Array.from(new Uint8Array(data), byte => String.fromCharCode(byte)).join("")).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

async function ask(work) {
  try {
    return await work();
  } catch (error) {
    throw new ApiError({ code: error.name === "InvalidStateError" ? "passkey_exists" : "passkey_cancelled" });
  }
}

export async function usePasskey() {
  const { challenge, rpId } = await send("/api/admin", "auth.passkeyBegin");
  const { id, response } = await ask(() => navigator.credentials.get({ publicKey: { challenge: toBytes(challenge), rpId, userVerification: "required" } }));
  await send("/api/admin", "auth.passkey", { id, clientData: toText(response.clientDataJSON), authData: toText(response.authenticatorData), signature: toText(response.signature) });
}

export async function addPasskey(name) {
  const { challenge, rpId, org, userId, email, name: person, algorithms, known } = await api("me.passkeyBegin");
  const { id, response } = await ask(() => navigator.credentials.create({ publicKey: {
    challenge: toBytes(challenge), rp: { id: rpId, name: org }, user: { id: toBytes(userId), name: email, displayName: person },
    pubKeyCredParams: algorithms.map(alg => ({ type: "public-key", alg })), excludeCredentials: known.map(key => ({ type: "public-key", id: toBytes(key) })),
    authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" }, attestation: "none",
  } }));
  await api("me.passkeyAdd", { name, id, clientData: toText(response.clientDataJSON), authData: toText(response.getAuthenticatorData()), publicKey: toText(response.getPublicKey()) });
}
