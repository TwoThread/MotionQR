// Scanner diagnostics (/nova-scan; ?diag=0 turns them off). The phone posts timing
// and detection counters every few seconds while it scans: no images, no
// tokens, no device identifiers beyond the camera's resolution and frame
// rate. Reports live in memory and in the function log.
//
//   POST /api/telemetry {session, ...counters} -> {ok}
//   GET  /api/telemetry                       -> {reports: [...]} (newest last)

const MAX_REPORTS = 120;
const MAX_BYTES = 4096;
const reports = [];

async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") return JSON.parse(req.body || "{}");
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BYTES) throw new Error("body too large");
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString() || "{}");
}

function send(res, code, obj) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(obj));
}

/**
 * Keep only plain numbers, short strings, and small objects and arrays of
 * those. Strings may be up to 100 characters: the scanner's ring profile
 * is three 96-character strings.
 */
function clean(value, depth = 0) {
  if (typeof value === "number") return Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.slice(0, 100);
  if (Array.isArray(value) && depth < 3) return value.slice(0, 8).map((v) => clean(v, depth + 1));
  if (value && typeof value === "object" && depth < 3) {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 40)) out[k.slice(0, 30)] = clean(v, depth + 1);
    return out;
  }
  return null;
}

export default async function handler(req, res) {
  try {
    if (req.method === "GET") return send(res, 200, { reports });
    if (req.method !== "POST") return send(res, 405, { error: "method" });
    const body = clean(await readBody(req));
    if (!body || typeof body.session !== "string") return send(res, 400, { error: "session" });
    const report = { at: new Date().toISOString(), ...body };
    reports.push(report);
    // Also in the function log, since memory is per instance.
    console.log(`nova-telemetry ${JSON.stringify(report)}`);
    while (reports.length > MAX_REPORTS) reports.shift();
    return send(res, 200, { ok: true });
  } catch {
    return send(res, 400, { error: "bad request" });
  }
}
