// GET /api/health   is everything working? 200, or 503 with what is not.
// For deploy/monitor.sh and the check that runs outside the server. Anyone can
// ask, so it names the part and nothing more, and answers from memory for a
// few seconds.
import { missingSettings } from "./_admin/config.js";
import { health } from "./_admin/data.js";

const KEEP_MS = 5000;
let last = { at: 0, failing: null };

export default async function handler(req, res) {
  if (Date.now() - last.at > KEEP_MS) {
    const failing = missingSettings().length ? Promise.resolve(["settings"]) : health().catch(error => { console.error(error); return ["database"]; });
    last = { at: Date.now(), failing }; // set before it is known, so that many who ask at once share one look
  }
  const failing = await last.failing;
  res.statusCode = failing.length ? 503 : 200;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify({ ok: !failing.length, failing }));
}
