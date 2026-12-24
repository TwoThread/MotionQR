import { PALETTES, lowContrast } from "/space/art.js";
import { sphereGradient } from "/space/sphere.js";
import { api } from "./api.js";
import { DEFAULT_DESIGN, cloud, testScan } from "./cloud.js";
import { h, icon } from "./dom.js";
import { button, busy, confirmDialog, count, dialog, empty, field, form, input, pageHead, segmented, toast } from "./ui.js";

const PRESETS = [
  ["Blue", "Cloud", "#33a5ef", "#3381da", "#ffffff"], ["Violet", "Cloud", "#6d4fd8", "#a2389b", "#ffffff"], ["Forest", "Cloud", "#0d7a5f", "#4b7a12", "#ffffff"], ["Sunset", "Cloud", "#d3372b", "#b0480a", "#fffaf2"],
  ["Ink", "Cloud", "#151515", "#4a4a55", "#ffffff"], ["Lilac", "Cloud", "#5a3fc0", "#8a2f86", "#e6e0f8"], ["Night", "Night", "#8f86ff", "#5fd0dc", "#000000"], ["Gold", "Night", "#ffce5c", "#ff9d6b", "#0b0b0f"],
  ["Indigo seed", "Seed", ...Object.values(PALETTES.Seed)], ["Ink seed", "Seed", "#16131f", "#4b4656", "#ffffff"], ["Marigold seed", "Seed", "#b8400a", "#c22f4c", "#fff8e6"], ["Sea seed", "Seed", "#0b6e8a", "#2a4fd6", "#ffffff"],
  ["Neon sphere", "Sphere", ...Object.values(PALETTES.Sphere)], ["Orchid sphere", "Sphere", "#9b55ed", "#ff9be8", "#130421"],
];
const LOOKS = [["Cloud", "Soft cloud"], ["Seed", "Seed"], ["Night", "Glowing"], ["Sphere", "Sphere"]];
const isDark = hex => { const n = parseInt(hex.slice(1), 16); return (77 * (n >> 16) + 150 * ((n >> 8) & 255) + 29 * (n & 255)) / 256 < 128; };

/** The display at the door, as people see it. */
function mock(design) {
  const preview = cloud(design, { size: 480, label: "Preview of the code" });
  const title = h("strong"), subtitle = h("span");
  const node = h("div", { class: "mock" }, title, preview.node, subtitle);
  return { node, show(next) {
    preview.show(next);
    node.style.background = next.colors.background;
    node.style.color = isDark(next.colors.background) ? "#fff" : "#151515";
    title.textContent = next.title || "";
    subtitle.textContent = next.subtitle || "";
  } };
}

function editDesign(record, ctx) {
  const design = structuredClone(record ?? { name: "", title: "Welcome", subtitle: "Scan to enter", ...DEFAULT_DESIGN });
  const face = mock(design), verdict = h("div", { class: "verdict", role: "status" });
  let tested = 0;
  const colour = key => {
    const hex = h("input", { type: "text", value: design.colors[key], maxlength: 7, spellcheck: "false", "aria-label": "Hex value", oninput: event => /^#[0-9a-f]{6}$/i.test(event.target.value) && set(event.target.value) });
    const well = h("input", { type: "color", value: design.colors[key], oninput: event => set(event.target.value) });
    const set = value => { design.colors[key] = value.toLowerCase(); well.value = value; if (document.activeElement !== hex) hex.value = value; update(); };
    const holder = field(key, { start: "Dots, from", end: "Dots, to", background: "Background" }[key], well);
    well.after(hex);
    return { holder, set };
  };
  const colours = { start: colour("start"), end: colour("end"), background: colour("background") };
  const paint = colors => { for (const key of Object.keys(colours)) colours[key].set(colors[key]); };
  const blend = h("p", { class: "hint" }, "The original Sphere blends violet, pink and gold. With a dot colour of your own it blends the two you choose.");
  function update() {
    tested++;
    blend.hidden = design.shape !== "Sphere" || sphereGradient(design.colors).length === 2;
    face.show(design);
    const poor = lowContrast(design.colors);
    verdict.className = `verdict ${poor ? "bad" : isDark(design.colors.background) ? "warn" : "good"}`;
    verdict.replaceChildren(icon(poor || isDark(design.colors.background) ? "warn" : "check", 18), h("p", {}, poor ? "These colours are too close in brightness. Scanners cannot read them, so they cannot be saved."
      : isDark(design.colors.background) ? "Dark backgrounds are less reliable: phone cameras tend to overexpose them. Try it on a real phone before you use it." : "Good contrast. Light backgrounds read best."));
    test.disabled = poor;
  }
  const test = button("Test scan", { mark: "scan", onclick: busy(async () => {
    const mine = ++tested;
    verdict.className = "verdict";
    verdict.replaceChildren(h("span", { class: "spinner" }), h("p", {}, "Reading it with the real scanner…"));
    const { good, poor } = await testScan(design);
    if (mine !== tested) return;
    verdict.className = `verdict ${good === null ? "bad" : poor === null ? "warn" : "good"}`;
    const time = seconds => (seconds === null ? "not read" : `read in ${seconds.toFixed(1)} s`);
    verdict.replaceChildren(icon(good === null || poor === null ? "warn" : "check", 18), h("p", {}, h("b", {}, `Close and bright: ${time(good)}. Far and dim: ${time(poor)}.`), " Simulated camera. A real phone can differ."));
  }) });
  const kept = {}; // each look comes back with the colours it had
  const wear = look => { kept[design.shape] = { ...design.colors }; design.shape = look; };
  const shape = h("div", {}), paintShape = () => shape.replaceChildren(segmented("Look", LOOKS, design.shape, value => { wear(value); paint(kept[value] ?? PALETTES[value]); }));
  paintShape();
  const presets = h("div", { class: "presets" }, PRESETS.map(([name, look, start, end, background]) => {
    const swatch = h("i"); swatch.style.background = `linear-gradient(135deg, ${(look === "Sphere" ? sphereGradient({ start, end }) : [start, end]).join(", ")})`; swatch.style.borderColor = background;
    return h("button", { type: "button", onclick: () => { wear(look); paintShape(); paint({ start, end, background }); } }, swatch, name);
  }));
  const speed = h("input", { type: "range", min: 0.6, max: 1.6, step: 0.1, value: design.speed, oninput: event => { design.speed = Number(event.target.value); update(); } });
  const words = key => ({ value: design[key], oninput: event => { design[key] = event.target.value; update(); } });
  const box = dialog(record ? record.name : "New design", h("div", { class: "design-editor" }, h("div", {}, face.node, h("div", { class: "actions" }, test), verdict), form([
    field("name", "Design name", input({ value: design.name, maxlength: 40, autofocus: !record })),
    h("div", { class: "field" }, h("span", { class: "label" }, "Start from"), presets),
    h("div", { class: "field", "data-field": "colors" }, h("div", { class: "colours" }, Object.values(colours).map(({ holder }) => holder)), blend, h("p", { class: "error" })),
    h("div", { class: "field" }, h("span", { class: "label" }, "Look"), shape),
    h("div", { class: "field" }, h("span", { class: "label" }, "Movement"), segmented("Movement", [["Orbit", "Orbit"], ["Bloom", "Bloom"], ["Wave", "Wave"]], design.motion, value => { design.motion = value; update(); })),
    field("speed", "Speed of the drift", speed, "Changes the feel. It does not change how fast a scan is."),
    field("title", "Text above the code", input({ maxlength: 60, ...words("title") })), field("subtitle", "Text below the code", input({ maxlength: 100, ...words("subtitle") })),
  ], "Save design", async values => {
    await api("designs.save", { ...design, name: values.name, ...(record && { id: record.id, rev: record.rev }) });
    box.close();
    toast("Design saved. Screens change within seconds.");
    ctx.refresh();
  }, record && button("Delete", { kind: "quiet-danger", onclick: () => confirmDialog(`Delete ${record.name}?`, "Screens that use it go back to the default design.", "Delete", async () => { await api("designs.delete", { id: record.id }); box.close(); ctx.refresh(); }) }))), { wide: true });
  update();
}

export async function designsPage(ctx) {
  const { screens, designs } = await api("screens.list");
  const write = ctx.can("screens.write"), add = () => write && button("New design", { mark: "plus", kind: "primary", onclick: () => editDesign(null, ctx) });
  if (write && ctx.detail === "new") {
    history.replaceState(null, "", "#designs");
    setTimeout(() => ctx.current() && editDesign(null, ctx));
  }
  return [pageHead("Designs", "How the codes look on your screens: colours, movement and the words around them.", add()),
    designs.length ? h("div", { class: "design-grid" }, designs.map(design => {
      const used = screens.filter(({ designId }) => designId === design.id).length, face = h("div", { class: "face" }, cloud(design, { size: 300, hover: true }).node);
      face.style.background = design.colors.background;
      return h(write ? "button" : "div", { ...(write && { type: "button", onclick: () => editDesign(design, ctx) }), class: "card design", "data-key": design.id }, face, h("strong", {}, design.name), h("small", {}, used ? `On ${count(used, "screen")}` : "Not in use"));
    })) : h("div", { class: "card" }, empty("Make the codes yours", "Screens use the blue cloud until you choose a design.", add(), "palette"))];
}
