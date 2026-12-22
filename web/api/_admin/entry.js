// One scan at a door: take the code, decide, write it down, tell the screen.
import { claimCode, finishCode } from "./codes.js";
import { all, recordEntry } from "./data.js";
import { decide } from "./policy.js";

export async function enter({ code, person, settings }) {
  const claimed = await claimCode(code);
  if (claimed.state !== "ok") {
    await recordEntry({ person, ok: false, reason: claimed.state, settings });
    return { ok: false, reason: claimed.state };
  }
  const { screen, reference, screenId } = claimed;
  const verdict = decide({ person, screen, rules: await all("rules"), settings });
  await Promise.all([
    recordEntry({ person, screen, ok: verdict.ok, reason: verdict.reason, settings }),
    finishCode(code, { ok: verdict.ok, reason: verdict.reason, name: verdict.ok ? person.name : "", screenId }),
  ]);
  return { ok: verdict.ok, reason: verdict.reason, screen: screen && { id: screen.id, name: screen.name, site: screen.site }, reference };
}
