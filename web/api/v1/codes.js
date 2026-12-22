// POST /api/v1/codes          make a single-use code
// GET  /api/v1/codes?code=..  was it used? (does not use it up)
import { codeState, issueCode, readCode } from "../_admin/codes.js";
import { need } from "../_admin/data.js";
import { invalid } from "../_admin/errors.js";
import { rest } from "../_admin/keys.js";
import { id, text } from "../_admin/validate.js";

export default rest({
  POST: ["codes.create", async ({ input }) => {
    const screenId = input.screenId === undefined ? null : id(input, "screenId");
    if (screenId) await need("screens", screenId);
    const ttl = input.ttl ?? 20;
    if (!Number.isInteger(ttl) || ttl < 5 || ttl > 300) throw invalid("ttl");
    const { code, payload, expiresAt } = await issueCode({ screenId, ttl, reference: text(input, "reference", { min: 0, max: 200 }) });
    return { code, payload, expiresAt };
  }],
  GET: ["codes.create", async ({ query }) => {
    const code = readCode(query.code);
    if (!code) throw invalid("code");
    const { state, ok, reason } = await codeState(code);
    return { state, ...(state === "used" && { ok, reason }) };
  }],
});
