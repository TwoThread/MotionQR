// GET /api/v1/entries[?before=..]   the entry log, newest first, 100 at a time
import { readLog } from "../_admin/data.js";
import { invalid } from "../_admin/errors.js";
import { rest } from "../_admin/keys.js";

export default rest({
  GET: ["entries.read", async ({ query }) => {
    const before = query.before === undefined ? undefined : Number(query.before);
    if (before !== undefined && !Number.isFinite(before)) throw invalid("before");
    const { items, next } = await readLog("entries", { before, count: 100 });
    return { entries: items, next };
  }],
});
