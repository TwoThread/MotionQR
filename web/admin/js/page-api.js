import { api } from "./api.js";
import { h } from "./dom.js";
import { ago, button, confirmDialog, dateTime, dialog, empty, field, form, iconButton, copy, input, pageHead, picker, secretBox, select, table, tag, toast } from "./ui.js";

const SCOPES = { "codes.create": "Create codes", "codes.verify": "Verify codes", "screens.read": "List screens", "people.read": "List people", "people.write": "Add and edit people", "entries.read": "Read the entry log" };

function create(scopes, ctx) {
  const chosen = picker("scopes", "What it may do", scopes.map(scope => [scope, SCOPES[scope]]), []);
  const box = dialog("New API key", form([field("name", "Name", input({ maxlength: 40, autofocus: true, placeholder: "Gym app server" })), chosen.node, field("days", "Works for", select([[30, "30 days"], [90, "90 days"], [365, "1 year"]], 90)),
    field("networks", "Only from these addresses (optional)", input({ maxlength: 500, placeholder: "203.0.113.7, 2001:db8::/32" }), "The addresses of your server. A stolen key then does not work from anywhere else.")], "Create key", async values => {
    const { key } = await api("keys.create", { name: values.name, scopes: chosen.value(), networks: values.networks, days: Number(values.days) });
    box.close();
    dialog("Your new key", [h("p", {}, "Copy it now. It is not shown again."), secretBox(key), h("p", { class: "hint" }, "Keep it on your server. Never put it in an app or a web page.")]);
    ctx.refresh();
  }));
}

// On a phone a long line goes on below, a little to the right, and breaks after a slash or a comma.
const lines = code => code.split("\n").map(line => h("span", {}, line.replace(/(\w\/|,)/g, "$1\n").split("\n").flatMap(part => [part, h("wbr")]), "\n"));
const example = (title, text, code) => h("section", { class: "example" }, h("h3", {}, title), h("p", {}, text), h("div", { class: "code" }, h("pre", { tabindex: 0 }, lines(code)), iconButton("copy", "Copy", () => copy(code))));
const call = (method, path, body) => `curl ${method === "POST" ? "-X POST " : ""}${location.origin}/api/v1/${path} \\\n  -H "Authorization: Bearer $MOTIONQR_KEY"${body ? ` \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(body)}'` : ""}`;

export async function apiPage(ctx) {
  const { keys, scopes } = await api("keys.list"), add = () => button("New key", { mark: "plus", kind: "primary", onclick: () => create(scopes, ctx) });
  return [pageHead("API", "Let your own server create codes, verify scans and keep people in sync.", add()),
    h("div", { class: "card" }, keys.length ? table("API keys", [["Name", ({ name }) => name], ["May", key => key.scopes.map(scope => tag(SCOPES[scope]))], ["Last used", ({ usedAt }) => (usedAt ? ago(usedAt) : "Never")], ["Ends", ({ expiresAt }) => (expiresAt < Date.now() ? tag("Ended", "bad") : dateTime(expiresAt))], ["", key => button("Delete", { "aria-label": `Delete ${key.name}`, onclick: () => confirmDialog(`Delete ${key.name}?`, "Servers that use it are refused at once.", "Delete", async () => { await api("keys.delete", { id: key.id }); toast("Key deleted"); ctx.refresh(); }) }), "end"]], keys) : empty("No keys yet", "Each server gets its own key, with only the permissions it needs.", add())),
    h("div", { class: "card docs" }, h("h2", {}, "How to use it"),
      example("Verify a scan", "Your app scans a code and sends it to your server. Your server knows who is signed in, and asks whether they may enter. The code is used up either way, and the screen shows the answer.", call("POST", "verify", { code: "SP:0123456789abcdef", ref: "M-1001" })),
      example("Create a code", "Makes a single-use code that lives 5 to 300 seconds. Add screenId to tie it to a door, or a reference to get your own text back when it is verified.", call("POST", "codes", { reference: "order-17", ttl: 60 })),
      example("Was it used?", "Checks a code without using it up.", call("GET", "codes?code=0123456789abcdef")),
      example("Add or update a person", "People are matched by ref, their number in your system. Send only what changed.", call("POST", "people", { ref: "M-1001", name: "Maya Levi", until: "2027-06-30" })),
      example("Read the entry log", "Newest first, 100 at a time. Pass next as before to go on.", call("GET", "entries")))];
}
