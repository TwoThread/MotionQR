// Local server for development.
// Usage: npm run dev   (then open http://localhost:3000)
//        npm run demo  (the same, with sample data in the dashboard)
import { createSite } from "./site.mjs";

if (process.argv.includes("--demo")) {
  const { seed } = await import("./seed.mjs");
  const { email, password } = await seed();
  console.log(`Demo dashboard: sign in with ${email} / ${password}`);
}
const port = Number(process.env.PORT) || 3000;
(await createSite()).listen(port, "127.0.0.1", () => console.log(`http://localhost:${port}`));
