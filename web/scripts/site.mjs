// Serves the site the way the Vercel deployment does: static files with clean
// addresses, the functions in api/, and the headers of vercel.json.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".woff2": "font/woff2", ".png": "image/png" };
const rules = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8")).headers.map(({ source, headers }) => ({ match: new RegExp(`^${source}$`), headers }));

// api/token.js answers /api/token. Names starting with _ are not public.
async function loadFunctions(allow, dir = "api") {
  const found = new Map();
  for (const item of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (item.name.startsWith("_")) continue;
    const name = `${dir}/${item.name}`, route = `/${name.replace(/\.js$/, "")}`;
    if (item.isDirectory()) for (const pair of await loadFunctions(allow, name)) found.set(...pair);
    else if (allow(route)) found.set(route, (await import(`../${name}`)).default);
  }
  return found;
}

const inside = file => file.startsWith(root + path.sep) && !file.slice(root.length).split(path.sep).some(part => part.startsWith(".") || part === "api");

/** `allow(path)` says which addresses exist. `/` can be sent on to `home`. */
export async function createSite({ allow = () => true, home } = {}) {
  const functions = await loadFunctions(allow);
  return http.createServer((req, res) => {
    let where;
    try {
      where = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    } catch {
      where = "";
    }
    const missing = () => { res.statusCode = 404; res.end("not found"); };
    for (const { match, headers } of rules) if (match.test(where)) for (const { key, value } of headers) res.setHeader(key, value);
    if (where === "/" && home) {
      res.statusCode = 302;
      res.setHeader("Location", home);
      return res.end();
    }
    if (functions.has(where)) return functions.get(where)(req, res);
    if (!allow(where) || where.includes("\0")) return missing();
    // like cleanUrls on Vercel: /scan is scan.html, /space is space/index.html
    let file = path.join(root, where);
    if (!path.extname(file)) file = fs.existsSync(`${file}.html`) ? `${file}.html` : path.join(file, "index.html");
    if (!inside(file) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return missing();
    res.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.method !== "GET" && req.method !== "HEAD") { res.statusCode = 405; return res.end(); }
    fs.createReadStream(file).pipe(res);
  });
}
