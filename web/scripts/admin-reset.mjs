// A way back in when the only owner lost their password or phone. Whoever can
// run it already holds the store's credentials.
//   KV_REST_API_URL=.. KV_REST_API_TOKEN=.. npm run admin-reset -- owner@example.com https://example.com
import { RESET_S, makeLink } from "../api/_admin/auth.js";
import { all, audit } from "../api/_admin/data.js";
import { hasRedis } from "../api/_admin/redis.js";

const [email, site] = process.argv.slice(2);
if (!hasRedis() || !email || !site) {
  console.error("Set KV_REST_API_URL and KV_REST_API_TOKEN, then: npm run admin-reset -- <email> <site address>");
  process.exit(1);
}
const admin = (await all("admins")).find(other => other.email === email.toLowerCase());
if (!admin) {
  console.error("No such account.");
  process.exit(1);
}
const token = await makeLink("reset", { id: admin.id, clearMfa: true }, RESET_S);
await audit({ id: null, name: "admin-reset" }, "team.reset", admin.email, "mfa");
console.log(`Open within an hour to choose a new password (this also turns two-step verification off):\n${new URL("/admin", site)}#link=${token}`);
