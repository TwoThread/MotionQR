// The dashboard's API: POST {op, input}. See _admin/http.js for the rules every
// call must meet, _admin/auth.js for accounts and _admin/ops.js for the rest.
import { loadSession, openOps, ownOps } from "./_admin/auth.js";
import { settings } from "./_admin/data.js";
import { Refusal } from "./_admin/errors.js";
import { endpoint, limit } from "./_admin/http.js";
import { perform } from "./_admin/ops.js";

export default endpoint(async ctx => {
  await loadSession(ctx);
  if (!ctx.session) await limit(`anyone:${ctx.net}`, 240, 60);
  if (Object.hasOwn(openOps, ctx.op)) return openOps[ctx.op](ctx);
  if (ctx.session?.stage !== "full") throw new Refusal(401, "signed_out");
  await limit(`admin:${ctx.admin.id}`, 600, 60);
  if (ctx.admin.mustChange && ctx.op !== "me.firstPassword") throw new Refusal(403, "new_password");
  if (Object.hasOwn(ownOps, ctx.op)) return ownOps[ctx.op](ctx);
  if (!ctx.admin.totp && (await settings()).requireMfa) throw new Refusal(403, "mfa_setup");
  return perform(ctx);
});
