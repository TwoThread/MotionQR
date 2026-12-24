// Builds elements. Text always goes in as text and never as HTML, so nothing a
// person typed can become markup. The page's Trusted Types policy enforces it.
const SVG = "http://www.w3.org/2000/svg";

function fill(node, props, children) {
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else if (name === "style") for (const [key, v] of Object.entries(value)) node.style.setProperty(key, v);
    else if (name === "value" || name === "checked" || name === "selected") node[name] = value;
    else node.setAttribute(name, value === true ? "" : value);
  }
  node.append(...children.flat(Infinity).filter(child => child != null && child !== false));
  return node;
}

export const h = (tag, props, ...children) => fill(document.createElement(tag), props, children);
export const svg = (tag, props, ...children) => fill(document.createElementNS(SVG, tag), props, children);

const ICONS = {
  grid: "M7 7h.01M17 7h.01M7 17h.01M17 17h.01", door: "M5 21h14M7 21V4.5A1.5 1.5 0 0 1 8.5 3h7A1.5 1.5 0 0 1 17 4.5V21M13.5 12h.01",
  palette: "M12 3a9 9 0 1 0 0 18c1.4 0 2-.9 2-1.8 0-1.3-1-1.5-1-2.6 0-.9.7-1.6 1.6-1.6H17a4 4 0 0 0 4-4c0-4.4-4-8-9-8zM7.5 12h.01M9.5 7.8h.01M14.5 7.8h.01",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5c.8-3.6 3.8-5.5 7.5-5.5s6.7 1.9 7.5 5.5",
  key: "M15.5 8.5h.01M9.7 11.9 3 18.6V21h3.5v-2.3h2.3v-2.3h1.9l1.4-1.4a6 6 0 1 0-2.4-3.1z",
  pulse: "M3 12h4l3-8 4 16 3-8h4", team: "M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 19.5c.6-3 3.2-4.8 6.5-4.8s5.9 1.8 6.5 4.8M16 4.8a3.5 3.5 0 0 1 0 6.4M18 15c2 .7 3.2 2.3 3.5 4.5",
  code: "M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5", gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 13.5a7.7 7.7 0 0 0 0-3l2-1.5-2-3.5-2.4 1a7.6 7.6 0 0 0-2.6-1.5L14 2.5h-4L9.6 5A7.6 7.6 0 0 0 7 6.5l-2.4-1-2 3.5 2 1.5a7.7 7.7 0 0 0 0 3l-2 1.5 2 3.5 2.4-1A7.6 7.6 0 0 0 9.6 19l.4 2.5h4l.4-2.5a7.6 7.6 0 0 0 2.6-1.5l2.4 1 2-3.5z",
  out: "M9.5 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h3.5M15 8l4 4-4 4M19 12H9.5", plus: "M12 7.5v9M7.5 12h9M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", close: "M6.5 6.5l11 11M17.5 6.5l-11 11",
  right: "M9.5 6l6 6-6 6", left: "M14.5 6l-6 6 6 6", arrow: "M5 12h14M13 6l6 6-6 6", search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16.2 16.2 20.5 20.5", check: "M5 12.5l4.5 4.5L19 7.5",
  lock: "M6.5 11h11a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 18.5v-6A1.5 1.5 0 0 1 6.5 11zM8 11V8a4 4 0 0 1 8 0v3", unlock: "M6.5 11h11a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 18.5v-6A1.5 1.5 0 0 1 6.5 11zM8 11V8a4 4 0 0 1 7.7-1.5",
  shield: "M12 3l7.5 3v5.5c0 4.5-3 8-7.5 9.5-4.5-1.5-7.5-5-7.5-9.5V6zM9 12l2.2 2.2L15.2 10", warn: "M12 4 2.8 20h18.4zM12 10v4.5M12 17.2h.01", copy: "M9 9h10v11H9zM15 9V4H5v11h4", download: "M12 4v11M7.5 11l4.5 4.5 4.5-4.5M4.5 20h15", upload: "M12 15.5V4.5M7.5 9 12 4.5 16.5 9M4.5 20h15",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.5 2", trash: "M5 7h14M10 7V4.5h4V7M7 7l.8 13h8.4L17 7M10.5 11v5M13.5 11v5", link: "M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1", phone: "M8 3h8a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 16 21H8a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 8 3zM11 18h2",
  bolt: "M13 3 5 13.5h6L10 21l8-10.5h-6z", menu: "M5 8h14M5 12h14M5 16h14",
  scan: "M4 8.5V5.5A1.5 1.5 0 0 1 5.5 4h3M15.5 4h3A1.5 1.5 0 0 1 20 5.5v3M20 15.5v3a1.5 1.5 0 0 1-1.5 1.5h-3M8.5 20h-3A1.5 1.5 0 0 1 4 18.5v-3M8 12h8",
};
export const icon = (name, size = 20) =>
  svg("svg", { viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor", "stroke-width": name === "grid" ? 4 : 1.6, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", class: `i-${name}` }, svg("path", { d: ICONS[name] }));

/** The lines of an icon, to walk along. */
export const pathOf = name => svg("path", { d: ICONS[name] });

export const logo = () => svg("svg", { viewBox: "0 0 40 40", width: 34, height: 34, fill: "currentColor", "aria-hidden": "true" },
  Array.from({ length: 24 }, (_, i) => {
    const angle = i * 2.39996, r = 3.1 * Math.sqrt(i + 0.6);
    return svg("circle", { cx: (20 + r * Math.cos(angle)).toFixed(1), cy: (20 + r * Math.sin(angle)).toFixed(1), r: (2 - i * 0.045).toFixed(2) });
  }));
