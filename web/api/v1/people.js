// GET  /api/v1/people[?ref=..]  list people
// POST /api/v1/people           add a person, or update the one with this ref
import { all, exclusive } from "../_admin/data.js";
import { rest } from "../_admin/keys.js";
import { savePerson } from "../_admin/ops.js";
import { text } from "../_admin/validate.js";

const FIELDS = ["name", "email", "phone", "ref", "groups", "from", "until", "status"];
const view = person => ({ id: person.id, ...Object.fromEntries(FIELDS.map(field => [field, person[field]])), hasPass: Boolean(person.device) });

export default rest({
  GET: ["people.read", async ({ query }) => ({ people: (await all("people")).filter(({ ref }) => !query.ref || ref === query.ref).map(view) })],
  POST: ["people.write", ({ input, actor, ip }) => exclusive(async () => {
    const ref = text(input, "ref", { max: 64 });
    const known = (await all("people")).find(person => person.ref === ref);
    const given = Object.fromEntries(FIELDS.filter(field => input[field] !== undefined).map(field => [field, input[field]]));
    const { id, rev } = known ?? {};
    return view(await savePerson({ actor, ip }, { status: "active", ...known, ...given, ref, id, rev }));
  })],
});
