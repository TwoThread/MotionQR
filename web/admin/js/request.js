// Calls the server and turns its error codes into words.

const TEXT = {
  offline: "No connection. Check your network and try again.", server_error: "Something went wrong on the server. Try again.", busy: "Someone else is saving right now. Try again.",
  forbidden: "Your role does not allow this.", not_found: "This no longer exists. Refresh the page.", conflict: "Someone changed this meanwhile. Close and open it again.",
  overloaded: "The server is busy with many sign-ins. Try again in a moment.",
  bad_passkey: "This passkey was not accepted. Sign in with your password.", passkey_cancelled: "No passkey was used. Try again, or sign in with your password.", passkey_exists: "This device already has a passkey for your account.", mfa_first: "Turn on two-step verification first.",
  bad_login: "Wrong username or password.", signed_out: "You were signed out. Sign in again.", link_expired: "This link was already used or has expired. Ask for a new one.",
  last_owner: "There must be at least one active owner.", too_many: "The limit for this list was reached.", too_large: "This file is too large.",
};
const REASON = {
  required: "This is required.", too_long: "This is too long.", invalid: "This is not valid.", wrong: "This is not correct.", taken: "This is already in use.", too_short: "Use at least 12 characters.",
  weak: "Too easy to guess. Avoid your name, email and common words.", before_start: "The end is before the start.", low_contrast: "These colours are too close in brightness to scan.",
  out_of_range: "Choose between 10 and 300 seconds.",
  same_time: "The end must differ from the start.", own_mfa_first: "Turn it on for your own account first.",
};

export class ApiError extends Error {
  constructor({ code, field, reason, wait, ...extra }) {
    super(code === "rate_limited" ? `Too many attempts. Try again in ${wait > 90 ? `${Math.ceil(wait / 60)} minutes` : `${wait} seconds`}.` : code === "invalid" ? REASON[reason] ?? REASON.invalid : TEXT[code] ?? TEXT.server_error);
    Object.assign(this, { code, field, ...extra });
  }
}

export async function send(url, op, input = {}) {
  let answer;
  try {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-MQ": "1" }, body: JSON.stringify({ op, input }), cache: "no-store" });
    answer = await res.json();
  } catch {
    throw new ApiError({ code: "offline" });
  }
  if (answer.error) throw new ApiError(answer.error);
  return answer.data;
}
