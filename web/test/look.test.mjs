// What the dashboard draws: the scans of a day and the hours of a rule.
import assert from "node:assert/strict";
import { test } from "node:test";

process.env.ADMIN_SECRET = "test-secret-that-is-long-enough-12345";
const { recordEntry, settings } = await import("../api/_admin/data.js");
const { perform } = await import("../api/_admin/ops.js");
const { addDays, local, moment } = await import("../api/_admin/time.js");
const { openHours } = await import("../admin/js/week.js");
const { busiestHour } = await import("../admin/js/day.js");

const at = (time, work) => { const clock = Date.now; Date.now = () => time; return Promise.resolve(work()).finally(() => { Date.now = clock; }); };

test("a day holds its own scans, by local time and without names", async () => {
  const config = await settings(), today = local(Date.now(), config.zone).day, day = addDays(today, -3);
  const gate = { id: "gate", name: "Gate", site: "" }, pool = { id: "pool", name: "Pool", site: "" }, person = { id: "p", name: "Maya Levi" };
  for (const [minutes, screen, ok] of [[-1, gate, true], [0, gate, true], [495, pool, false], [1439, gate, true], [1440, gate, true]]) {
    await at(moment(day, minutes, config.zone), () => recordEntry({ person, screen, ok, reason: ok ? "ok" : "no_rule", settings: config }));
  }
  const viewer = { id: "v", role: "viewer" }, found = await perform({ op: "day", input: { day }, admin: viewer });
  const name = place => found.doors[place].name;
  assert.deepEqual(found.scans.map(([minute, place, ok]) => [minute, name(place), ok]), [[0, "Gate", 1], [495, "Pool", 0], [1439, "Gate", 1]]);
  assert.ok(!JSON.stringify(found).includes("Maya"));
  assert.equal(found.today, today);
  assert.deepEqual((await perform({ op: "day", input: {}, admin: viewer })).scans, []);
  await assert.rejects(perform({ op: "day", input: { day: "2026-02-31" }, admin: viewer }));
});

test("the week shows the hours of a rule, also past midnight and in part", () => {
  const night = openHours({ days: [6], from: "22:30", to: "05:00" });
  assert.deepEqual([night[6][21], night[6][22], night[6][23], night[0][0], night[0][4], night[0][5], night[6][0]], [0, 30, 60, 60, 60, 0, 0]);
  assert.ok(openHours({ days: [0, 1, 2, 3, 4, 5, 6], from: "00:00", to: "24:00" }).flat().every(minutes => minutes === 60));
  for (const [from, to] of [["", "10:00"], ["8", "10:00"], ["08:00", "08:00"], ["25:00", "26:00"]]) assert.ok(openHours({ days: [1], from, to }).flat().every(minutes => minutes === 0));
});

test("the busiest hour counts entries only, and needs a few", () => {
  assert.equal(busiestHour([[600, 0, 1], [610, 0, 1]]), null);
  assert.equal(busiestHour([[600, 0, 1], [610, 0, 1], [659, 0, 1], ...Array(9).fill([720, 0, 0])]), 10);
});
