// A day of entries as a ring of dots. The ring is a clock of 24 hours with
// noon at the top: every scan is a dot at its time, in the colour of the hour.
// Another day is the same dots in other places.
import { Swarm, sky } from "./dots.js";
import { h } from "./dom.js";

const BINS = 96, STEP = 1440 / BINS; // a quarter of an hour each
const INNER = 0.305, OUTER = 0.478, PITCH = 0.0205, DOT = 0.0083;
const ROWS = Math.floor((OUTER - INNER) / PITCH);
const WHITE = [255, 255, 255];
const angleOf = minute => 2 * Math.PI * minute / 1440 + Math.PI / 2; // midnight at the bottom
const two = n => String(n).padStart(2, "0");
export const hours = hour => `${two(hour)}:00 to ${two((hour + 1) % 24)}:00`;

/** The busiest hour of the entries, or null when none stands out. */
export function busiestHour(scans) {
  const by = Array(24).fill(0);
  for (const [minute,, ok] of scans) if (ok) by[Math.floor(minute / 60)]++;
  const top = Math.max(...by);
  return top > 2 ? by.indexOf(top) : null;
}

/** `onhour(text | null)` hears what the pointer is over. */
export function dayRing(size, onhour) {
  let data = { scans: [], minute: 0, day: "", today: "" }, door = null, over = null, each = 1;
  const swarm = new Swarm(size, { className: "dots day-ring", under(g, n, seconds) {
    // the quarters of the day, with those still to come kept faint
    const live = data.day === data.today;
    for (let bin = 0; bin < BINS; bin++) {
      const a = angleOf((bin + 0.5) * STEP), hour = bin % 4 === 0, past = !live || bin * STEP <= data.minute;
      const on = over !== null && Math.floor(bin / 4) === over;
      g.beginPath();
      g.fillStyle = `rgb(255 255 255 / ${on ? 1 : past ? (hour ? 0.5 : 0.26) : 0.12})`;
      g.arc((0.5 + (INNER - 0.024) * Math.cos(a)) * n, (0.5 + (INNER - 0.024) * Math.sin(a)) * n, (hour ? 0.0042 : 0.0026) * n, 0, 2 * Math.PI);
      g.fill();
    }
    if (live) {
      const a = angleOf(data.minute), c = Math.cos(a), s = Math.sin(a), beat = 0.5 + 0.5 * Math.sin(3 * seconds);
      g.strokeStyle = "#fff";
      g.lineCap = "round";
      g.lineWidth = 0.0045 * n;
      g.beginPath();
      g.moveTo((0.5 + (INNER - 0.045) * c) * n, (0.5 + (INNER - 0.045) * s) * n);
      g.lineTo((0.5 + (INNER - 0.012) * c) * n, (0.5 + (INNER - 0.012) * s) * n);
      g.stroke();
      g.fillStyle = `rgb(255 255 255 / ${0.14 + 0.16 * beat})`;
      g.beginPath();
      g.arc((0.5 + (INNER - 0.045) * c) * n, (0.5 + (INNER - 0.045) * s) * n, (0.012 + 0.006 * beat) * n, 0, 2 * Math.PI);
      g.fill();
    }
  } });
  const node = h("div", { class: "ring-box", role: "img", tabindex: 0 }, swarm.node, [["12", 720], ["18", 1080], ["00", 0], ["06", 360]].map(([text, minute]) =>
    h("span", { class: "ring-hour", "aria-hidden": "true", style: { left: `${50 + 100 * (INNER - 0.075) * Math.cos(angleOf(minute))}%`, top: `${50 + 100 * (INNER - 0.075) * Math.sin(angleOf(minute))}%` } }, text)));

  function paint(options) {
    const bins = Array.from({ length: BINS }, () => []);
    for (const scan of data.scans) bins[Math.min(BINS - 1, Math.floor(scan[0] / STEP))].push(scan);
    each = Math.max(1, Math.ceil(Math.max(...bins.map(({ length }) => length)) / ROWS));
    const places = [];
    bins.forEach((bin, i) => {
      // allowed first, refused at the outside; a dot stands for `each` scans
      const sorted = [...bin].sort((a, b) => b[2] - a[2]), a = angleOf((i + 0.5) * STEP);
      for (let row = 0; row * each < sorted.length; row++) {
        const group = sorted.slice(row * each, (row + 1) * each), ok = group.filter(scan => scan[2]).length * 2 >= group.length, r = INNER + 0.012 + row * PITCH;
        places.push({ x: 0.5 + r * Math.cos(a), y: 0.5 + r * Math.sin(a), r: DOT * (ok ? 1 : 1.12), color: ok ? sky((i + 0.5) / BINS) : WHITE, hollow: !ok,
          dim: (door !== null && !group.some(scan => scan[1] === door)) || (over !== null && Math.floor(i / 4) !== over) });
      }
    });
    swarm.alive = data.day === data.today ? () => [0, 0, 1] : null; // the hand beats
    swarm.set(places, options);
  }
  const count = hour => {
    const scans = data.scans.filter(([minute, at]) => Math.floor(minute / 60) === hour && (door === null || at === door)), ok = scans.filter(scan => scan[2]).length;
    return { ok, no: scans.length - ok };
  };
  const look = hour => {
    if (hour === over) return;
    over = hour;
    for (const dot of swarm.dots) if (!dot.gone) {
      const at = Math.floor(((Math.atan2(dot.to.y - 0.5, dot.to.x - 0.5) - Math.PI / 2) / (2 * Math.PI) + 2) % 1 * 24);
      dot.to.dim = over !== null && at !== over;
    }
    if (over === null && door !== null) paint({ spread: 0 });
    swarm.wake();
    onhour(hour === null ? null : { hour, ...count(hour) });
  };
  const point = event => {
    const box = node.getBoundingClientRect(), x = (event.clientX - box.left) / box.width - 0.5, y = (event.clientY - box.top) / box.height - 0.5, r = Math.hypot(x, y);
    look(r < 0.2 || r > 0.5 ? null : Math.floor(((Math.atan2(y, x) - Math.PI / 2) / (2 * Math.PI) + 2) % 1 * 24));
  };
  for (const name of ["pointermove", "pointerdown"]) node.addEventListener(name, point);
  for (const name of ["pointerleave", "blur"]) node.addEventListener(name, () => look(null));
  node.addEventListener("keydown", event => {
    const by = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (by) { event.preventDefault(); look(((over ?? 12 - by) + by + 24) % 24); }
    else if (event.key === "Escape") look(null);
  });
  return {
    node,
    show(next, options) {
      data = next;
      over = null;
      if (door !== null && door >= next.doors.length) door = null;
      const ok = next.scans.filter(scan => scan[2]).length;
      node.setAttribute("aria-label", `Entries by the hour: ${ok} allowed, ${next.scans.length - ok} refused. Use the arrow keys to go through the hours.`);
      paint(options);
    },
    only(index) { door = index; paint({ spread: 0 }); },
    get each() { return each; },
  };
}
