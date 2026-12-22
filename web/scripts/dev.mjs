// Local server that mimics the Vercel deployment: static files, the functions
// in api/, and the headers of vercel.json.
// Usage: npm run dev   (then open http://localhost:3000)
//        npm run demo  (the same, with sample data in the dashboard)

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.PORT) || 3000;
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".woff2": "font/woff2" };
const rules = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8")).headers.map(({ source, headers }) => ({ match: new RegExp(`^${source}$`), headers }));

process.env.ADMIN_SETUP_KEY ||= "local-setup-key";

// api/token.js answers /api/token. Names starting with _ are not public.
async function loadFunctions(dir = "api") {
  const found = new Map();
  for (const item of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (item.name.startsWith("_")) continue;
    const name = `${dir}/${item.name}`;
    if (item.isDirectory()) for (const [route, handler] of await loadFunctions(name)) found.set(route, handler);
    else found.set(`/${name.replace(/\.js$/, "")}`, (await import(`../${name}`)).default);
  }
  return found;
}
const functions = await loadFunctions();

if (process.argv.includes("--demo")) {
  const { seed } = await import("./seed.mjs");
  const { email, password } = await seed();
  console.log(`Demo dashboard: sign in with ${email} / ${password}`);
} else console.log(`Dashboard setup key: ${process.env.ADMIN_SETUP_KEY}`);

http
  .createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    for (const { match, headers } of rules) if (match.test(url.pathname)) for (const { key, value } of headers) res.setHeader(key, value);
    if (functions.has(url.pathname)) return functions.get(url.pathname)(req, res);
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
  .listen(port, "127.0.0.1", () => console.log(`http://localhost:${port}`));
