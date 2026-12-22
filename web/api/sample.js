// Scanner samples (/nova-scan, "שלח דגימה" button, sent only when the person
// presses it). A sample is the scanner's own analysis input for about two
// seconds: 256x256 JPEG frames of the area it reads (the centre square of
// the camera, or its zoomed crop on a far cloud), with frame times. Failed
// reads can then be replayed through the reader exactly as the phone saw
// them. Samples live in memory only, the last few are kept.
//
//   POST /api/sample {session, frames: [{t, roi, jpeg}], camera, note} -> {id}
//   GET  /api/sample                -> {samples: [{id, at, session, n, camera}]}
//   GET  /api/sample?id=..          -> the whole sample, frames included
//   GET  /api/sample?id=..&frame=k  -> frame k as image/jpeg

const MAX_SAMPLES = 6;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_FRAMES = 90;
const samples = [];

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

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export default async function handler(req, res) {
  try {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET") {
      const id = url.searchParams.get("id");
      if (!id) return send(res, 200, { samples: samples.map(({ frames, ...s }) => ({ ...s, n: frames.length })) });
      const s = samples.find((x) => x.id === id);
      if (!s) return send(res, 404, { error: "unknown sample" });
      const k = url.searchParams.get("frame");
      if (k === null) return send(res, 200, s);
      const f = s.frames[Number(k)];
      if (!f) return send(res, 404, { error: "unknown frame" });
      res.statusCode = 200;
      res.setHeader("Content-Type", "image/jpeg");
      res.setHeader("Cache-Control", "no-store");
      return res.end(Buffer.from(f.jpeg.split(",")[1] ?? "", "base64"));
    }
    if (req.method !== "POST") return send(res, 405, { error: "method" });
    const body = await readBody(req);
    if (typeof body.session !== "string" || !Array.isArray(body.frames)) return send(res, 400, { error: "sample" });
    const frames = body.frames
      .slice(0, MAX_FRAMES)
      .filter((f) => f && typeof f.jpeg === "string" && f.jpeg.startsWith("data:image/jpeg;base64,"))
      .map((f) => ({ t: num(f.t), roi: !!f.roi, jpeg: f.jpeg }));
    if (!frames.length) return send(res, 400, { error: "no frames" });
    const cam = body.camera && typeof body.camera === "object" ? body.camera : {};
    const sample = {
      id: Math.random().toString(36).slice(2, 10),
      at: new Date().toISOString(),
      session: body.session.slice(0, 20),
      camera: { w: num(cam.w), h: num(cam.h), fps: num(cam.fps) },
      frames,
    };
    samples.push(sample);
    while (samples.length > MAX_SAMPLES) samples.shift();
    console.log(`nova-sample ${sample.id} session=${sample.session} frames=${frames.length}`);
    return send(res, 200, { id: sample.id });
  } catch {
    return send(res, 400, { error: "bad request" });
  }
}
