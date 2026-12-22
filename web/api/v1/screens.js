// GET /api/v1/screens   the screens, and whether each is online
import { rest } from "../_admin/keys.js";
import { listScreens } from "../_admin/ops.js";

export default rest({
  GET: ["screens.read", async () => ({ screens: (await listScreens()).map(({ id, name, site, status, online, seen }) => ({ id, name, site, status, online, seen })) })],
});
