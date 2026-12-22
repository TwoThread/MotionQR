// POST /api/v1/verify {code}                    is this code genuine? Uses it up.
// POST /api/v1/verify {code, personId | ref}    ... and may this person enter?
import { claimCode, finishCode, readCode } from "../_admin/codes.js";
import { all, get, settings } from "../_admin/data.js";
import { enter } from "../_admin/entry.js";
import { invalid, missing } from "../_admin/errors.js";
import { rest } from "../_admin/keys.js";
import { id, text } from "../_admin/validate.js";

async function personOf(input) {
  if (input.personId !== undefined) return (await get("people", id(input, "personId"))) ?? Promise.reject(missing());
  const ref = text(input, "ref", { max: 64 });
  return (await all("people")).find(person => person.ref === ref) ?? Promise.reject(missing());
}

export default rest({
  POST: ["codes.verify", async ({ input }) => {
    const code = readCode(input.code);
    if (!code) throw invalid("code");
    if (input.personId !== undefined || input.ref !== undefined) {
      const person = await personOf(input); // before the code is used up
      const { ok, reason, screen = null, reference = "" } = await enter({ code, person, settings: await settings() });
      return { ok, reason, screen, reference, personId: person.id };
    }
    const { state, screen, reference = "" } = await claimCode(code);
    if (state !== "ok") return { ok: false, reason: state };
    // A door's code opens for a person, so without one it is only recognised.
    await finishCode(code, { ok: !screen, reason: "verified", name: "", screenId: screen?.id ?? null });
    return { ok: true, reason: "genuine", reference, screen: screen && { id: screen.id, name: screen.name, site: screen.site } };
  }],
});
