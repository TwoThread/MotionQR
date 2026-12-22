// The dashboard on a server of our own, behind a proxy that adds HTTPS (see
// deploy/). Serves the dashboard, the door display, the pass and the API, and
// not the demo pages or the scanner diagnostics.
import fs from "node:fs";
import { createSite } from "./site.mjs";

const PUBLIC = [/^\/(admin|door|pass|space|js|vendor)(\/|$)/, /^\/api\/(admin|access|v1\/[a-z]+)$/];
const isPublic = where => !where.endsWith(".md") && PUBLIC.some(match => match.test(where));
const site = await createSite({ home: "/admin", allow: isPublic });
site.requestTimeout = 30e3;
site.headersTimeout = 10e3;

const socket = process.env.LISTEN_SOCKET;
if (socket) {
  fs.rmSync(socket, { force: true }); // left over if the last run was killed
  site.listen(socket, () => fs.chmodSync(socket, 0o770));
} else {
  site.listen(Number(process.env.PORT) || 3000, "127.0.0.1");
}
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    site.close(() => process.exit(0));
    site.closeIdleConnections();
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
