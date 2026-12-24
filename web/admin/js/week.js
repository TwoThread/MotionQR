// The hours a rule opens doors, as a week of dots: a row for each day and a
// dot for each hour, small where only a part of the hour is open.
import { h, svg } from "./dom.js";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const minutes = text => (/^\d{1,2}:\d\d$/.test(text) ? Number(text.split(":")[0]) * 60 + Number(text.split(":")[1]) : null);

/** Minutes of each hour of the week that are open: 7 days of 24 numbers. */
export function openHours({ days, from, to }) {
  const open = Array.from({ length: 7 }, () => Array(24).fill(0)), start = minutes(from), end = minutes(to);
  if (start === null || end === null || start === end || start >= 1440 || end > 1440) return open;
  const fill = (day, a, b) => { for (let hour = 0; hour < 24; hour++) open[day % 7][hour] = Math.min(60, open[day % 7][hour] + Math.max(0, Math.min(b, 60 * hour + 60) - Math.max(a, 60 * hour))); };
  for (const day of days) {
    if (start < end) fill(day, start, end);
    else { fill(day, start, 1440); fill(day + 1, 0, end); } // on into the next day
  }
  return open;
}

/** `label` says the same in words, for those who do not see the picture. */
export function weekMap(label) {
  const node = svg("svg", { viewBox: "0 0 292 92", class: "week", role: "img", "aria-label": label });
  const dots = DAYS.map((name, day) => {
    node.append(svg("text", { x: 0, y: 12 + 11 * day }, name));
    return Array.from({ length: 24 }, (_, hour) => { const dot = svg("circle", { cx: 33 + 11 * hour, cy: 9 + 11 * day, r: 1.3 }); node.append(dot); return dot; });
  });
  for (const hour of [0, 6, 12, 18]) node.append(svg("text", { x: 33 + 11 * hour, y: 90, "text-anchor": "middle" }, String(hour).padStart(2, "0")));
  return { node, show(rule) {
    openHours(rule).forEach((hours, day) => hours.forEach((open, hour) => {
      dots[day][hour].setAttribute("class", open ? "on" : "");
      dots[day][hour].style.setProperty("--grow", open ? 1 + 2 * Math.sqrt(open / 60) : 1);
    }));
    return this;
  } };
}
