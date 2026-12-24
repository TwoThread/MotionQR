// Our own server (scripts/serve.mjs): what it gives out, and what it must not.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createSite, dashboardOnly } from "../scripts/site.mjs";

let site, home;
before(async () => {
  site = await createSite({ home: "/admin", allow: dashboardOnly });
  await new Promise(done => site.listen(0, "127.0.0.1", done));
  home = `http://127.0.0.1:${site.address().port}`;
});
after(() => site.close());

/** The path goes out as written: fetch would tidy it first. */
const get = async where => {
  const { request } = await import("node:http");
  return new Promise((resolve, reject) => request(home, { path: where }, res => {
    let body = "";
    res.setEncoding("utf8").on("data", part => { body += part; }).on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
  }).on("error", reject).end());
};

test("every file that the three pages load is served, with the page's strict headers", async () => {
  const seen = new Set(), queue = ["/admin", "/door", "/pass"];
  while (queue.length) {
    const where = queue.pop();
    if (seen.has(where)) continue;
    seen.add(where);
    const { status, headers, body } = await get(where);
    assert.equal(status, 200, where);
    if (/^\/(admin|door|pass)/.test(where)) assert.match(headers["content-security-policy"], /default-src 'none'/, where);
    if (/\.(woff2|css)$/.test(where)) continue;
    for (const [, next] of body.matchAll(/(?:from |import |import\(|src=|href=)"([./][^"#]*)"/g)) queue.push(new URL(next, new URL(where, home)).pathname);
  }
  assert.ok(seen.size > 25, `only ${seen.size} files found`);
});

test("nothing else is served, however the address is written", async () => {
  for (const where of [
    "/scripts/seed.mjs", "/package.json", "/test/admin.test.mjs", "/admin/README.md", "/space", "/space/index.html", "/space/studio.js", "/orbit", "/api/token", "/api/_admin/config.js",
    "/admin/..%2fscripts%2fseed.mjs", "/admin/%2e%2e%2fpackage.json", "/admin/..%2f..%2fdeploy%2fcompose.yml", "/admin/..%5cpackage.json", "/admin//js/main.js", "/admin/js/main.js%00", "/door/..%2fapi%2fadmin.js", "/%", "//",
  ]) assert.equal((await get(where)).status, 404, where);
});
