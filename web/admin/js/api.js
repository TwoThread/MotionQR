// Calls of the signed-in dashboard. The session is in a cookie this code
// cannot read.
import { askPassword } from "./auth.js";
import { send } from "./request.js";

export async function api(op, input) {
  try {
    return await send("/api/admin", op, input);
  } catch (error) {
    if (error.code === "reauth" && (await askPassword())) return api(op, input);
    if (error.code === "signed_out" || ["mfa_setup", "new_password"].includes(error.code)) dispatchEvent(new Event("session-changed"));
    throw error;
  }
}
