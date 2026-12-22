// Local server that mimics the Vercel deployment: static files + /api/token + /api/telemetry.
// Usage: npm run dev   (then open http://localhost:3000)

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import handler from "../api/token.js";
import telemetry from "../api/telemetry.js";
import sample from "../api/sample.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.PORT) || 3000;
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json" };

http
  .createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/token") return handler(req, res);
    if (url.pathname === "/api/telemetry") return telemetry(req, res);
    if (url.pathname === "/api/sample") return sample(req, res);
    let p = url.pathname === "/" ? "/index.html" : url.pathname;
    // like cleanUrls on Vercel: /scan is scan.html, /space is space/index.html
    if (!path.extname(p)) p = fs.existsSync(path.join(root, p + ".html")) ? p + ".html" : path.join(p, "index.html");
    const file = path.join(root, p);
    if (!file.startsWith(root + path.sep) || file.includes(`${path.sep}api${path.sep}`) || !fs.existsSync(file)) {
      res.statusCode = 404;
      return res.end("not found");
    }
    res.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
    fs.createReadStream(file).pipe(res);
  })
  .listen(port, () => console.log(`http://localhost:${port}`));
