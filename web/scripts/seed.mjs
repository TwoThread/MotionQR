// Invented data for trying the dashboard locally. In memory only.
import crypto from "node:crypto";
import { newAdmin } from "../api/_admin/auth.js";
import { put, recordEntry, saveSettings, settings } from "../api/_admin/data.js";
import { sha256 } from "../api/_admin/crypto.js";
import { decide } from "../api/_admin/policy.js";
import { hasRedis, one } from "../api/_admin/redis.js";
import { addDays, local, moment } from "../api/_admin/time.js";

let state = 7;
const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
const pick = list => list[Math.floor(random() * list.length)];
const id = name => sha256(name).slice(0, 12);

export async function seed() {
  if (hasRedis()) throw new Error("The demo data is for the in-memory store only.");
  const email = "owner@example.com", password = crypto.randomBytes(12).toString("base64url");
  const now = Date.now();
  await put("admins", await newAdmin({ mail: email, name: "Noa Barak", role: "owner", secret: password }));
  await put("admins", { ...(await newAdmin({ mail: "desk@example.com", name: "Ido Segev", role: "operator", secret: password })), lastLoginAt: now - 4e6 });
  await saveSettings({ ...(await settings()), org: "Motion Studio", requireMfa: false, ...(process.env.DEMO_ZONE && { zone: process.env.DEMO_ZONE }) });

  const groups = ["Members", "Staff", "Trainers", "Cleaning"].map(name => ({ id: id(name), name, createdAt: now }));
  for (const group of groups) await put("groups", group);
  const designs = [
    { name: "Blue cloud", shape: "Cloud", motion: "Orbit", colors: { start: "#33a5ef", end: "#3381da", background: "#ffffff" }, title: "Welcome", subtitle: "Open your pass and scan" },
    { name: "Brand violet", shape: "Cloud", motion: "Wave", colors: { start: "#6d4fd8", end: "#a2389b", background: "#ffffff" }, title: "Good to see you", subtitle: "Scan to enter" },
    { name: "Night", shape: "Night", motion: "Bloom", colors: { start: "#8f86ff", end: "#5fd0dc", background: "#000000" }, title: "", subtitle: "Scan to enter" },
    { name: "Seed", shape: "Seed", motion: "Orbit", colors: { start: "#492fea", end: "#e0355f", background: "#ffffff" }, title: "Welcome", subtitle: "Open your pass and scan" },
    { name: "Neon sphere", shape: "Sphere", motion: "Orbit", colors: { start: "#492fea", end: "#ffde60", background: "#000000" }, title: "Welcome", subtitle: "Scan to enter" },
  ].map(design => ({ id: id(design.name), speed: 1, createdAt: now, ...design }));
  for (const design of designs) await put("designs", design);

  const places = [["Main entrance", "Downtown"], ["Weights room", "Downtown"], ["Yoga studio", "Downtown"], ["Staff room", "Downtown"], ["Main entrance", "Harbour"], ["Pool", "Harbour"], ["Car park", "Harbour"], ["Side entrance", "Hilltop"]];
  const screens = [];
  for (const [i, [name, site]] of places.entries()) {
    const screen = { id: id(name + site), name: i === 4 ? "Harbour entrance" : name, site, note: "", status: i === 6 ? "disabled" : "active", designId: designs[i % designs.length].id, keyHash: i === 7 ? null : sha256(name), createdAt: now };
    screens.push(await put("screens", screen));
    if (i < 6) await one("SET", `seen:${screen.id}`, i === 5 ? now - 54e5 : now + 36e5);
  }
  const rules = [
    { name: "Members, opening hours", who: { all: false, groups: [groups[0].id], people: [] }, where: { all: false, sites: [], screens: [0, 1, 2, 4, 5].map(i => screens[i].id) }, days: [0, 1, 2, 3, 4, 5], from: "06:00", to: "23:00" },
    { name: "Staff and trainers, everywhere", who: { all: false, groups: [groups[1].id, groups[2].id], people: [] }, where: { all: true, sites: [], screens: [] }, days: [0, 1, 2, 3, 4, 5, 6], from: "00:00", to: "24:00" },
    { name: "Night cleaning, Downtown", who: { all: false, groups: [groups[3].id], people: [] }, where: { all: false, sites: ["Downtown"], screens: [] }, days: [0, 1, 2, 3, 4], from: "22:00", to: "05:00" },
  ].map(rule => ({ id: id(rule.name), enabled: true, createdAt: now, ...rule }));
  for (const rule of rules) await put("rules", rule);

  const config = await settings();
  const today = local(now, config.zone).day;
  const first = ["Maya", "Jonathan", "Tamar", "Uri", "Shira", "Omer", "Lior", "Hila", "Itai", "Roni", "Dana", "Guy", "Neta", "Alon", "Michal", "Yarden"];
  const last = ["Levi", "Cohen", "Peretz", "Azoulay", "Mizrahi", "Friedman", "Dahan", "Shapira", "Biton", "Rosen"];
  const people = [];
  for (let i = 0; i < 46; i++) {
    const name = `${first[i % 16]} ${last[(i * 7 + Math.floor(i / 16)) % 10]}`;
    const group = i % 9 === 4 ? groups[1] : i % 11 === 6 ? groups[2] : i === 20 ? groups[3] : groups[0];
    people.push(await put("people", { id: id(name + i), name, email: `member${i + 1}@example.com`, phone: "", ref: `M-${1001 + i}`, groups: [group.id], from: "", until: i % 13 === 5 ? addDays(today, 4) : "", status: i % 17 === 9 ? "suspended" : "active", device: i % 6 === 5 ? null : { id: id(`d${i}`), at: now - i * 3e6 }, createdAt: now - i * 36e5 }));
  }

  // Sixty days of scans, decided by the real rules.
  const clock = Date.now;
  for (let back = 59; back >= 0; back--) {
    const day = addDays(today, -back);
    const count = Math.round((back < 14 ? 90 + 50 * random() : 60 + 30 * random()) * (new Date(`${day}T00:00:00Z`).getUTCDay() === 6 ? 0.25 : 1));
    const times = Array.from({ length: count }, () => moment(day, 60 * pick([6, 7, 7, 8, 9, 12, 16, 17, 18, 18, 19, 20, 21]) + Math.floor(60 * random()), config.zone)).filter(at => at < now).sort();
    for (const at of times) {
      const person = pick(people), screen = pick(random() < 0.75 ? [screens[0], screens[1], screens[4]] : screens);
      const { ok, reason } = decide({ person, screen, rules, settings: config, at });
      Date.now = () => at;
      await recordEntry({ person, screen, ok, reason, settings: config }).finally(() => { Date.now = clock; });
    }
  }
  return { email, password };
}
