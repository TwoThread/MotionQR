// Setting up, signing in, two-step verification and confirming the password.
import qrcode from "/vendor/qrcode.mjs";
import { api } from "./api.js";
import { h, logo, svg } from "./dom.js";
import { mark } from "./dots.js";
import { hasPasskeys, usePasskey } from "./passkeys.js";
import { send } from "./request.js";
import { busy, button, dialog, field, form, input, saveCsv, secretBox, showError, toast } from "./ui.js";

const STORY = ["seed", "phone", "scan", "door", "check"], STORY_MS = 3400;
/** The same dots, over and over: a code, a phone, a scan, a door, a yes. */
function story() {
  const art = mark("seed", { size: 640, count: 760, colors: "sky" });
  let at = 0;
  const next = setInterval(() => {
    if (!art.node.isConnected) return clearInterval(next);
    if (!document.hidden && art.node.checkVisibility()) art.to(STORY[++at % STORY.length]);
  }, STORY_MS);
  return art.node;
}

const layout = (title, text, content) => h("main", { class: "auth" },
  h("section", { class: "auth-card" }, h("div", { class: "auth-logo" }, logo(), "Motion QR"), h("h1", {}, title), text && h("p", {}, text), content),
  h("aside", { class: "auth-art", "aria-hidden": "true" }, story()));

const secret = (name, label, props, hint) => field(name, label, input({ type: "password", autocomplete: "new-password", maxlength: 128, ...props }), hint);
const PASSWORD_HINT = "At least 12 characters. A few unrelated words work well.";
const reload = () => dispatchEvent(new Event("session-changed"));

export const notConfigured = needs => layout("Almost there", "The server needs a database before it can run. Connect it to the project in Vercel, under Storage, then redeploy.", h("ul", { class: "needs" }, needs.map(name => h("li", {}, h("code", {}, name === "Redis" ? "Upstash Redis" : name)))));

/** The first sign-in: replace the password that was in the server's log. */
export const newPasswordPage = () => layout("Choose your password", "It replaces the one-time password you signed in with.", form([
  field("name", "Your name", input({ maxlength: 80, autocomplete: "name", autofocus: true })),
  h("input", { type: "text", value: "admin", autocomplete: "username", hidden: true, readonly: true }),
  secret("password", "New password", {}, PASSWORD_HINT),
], "Save", async values => { await api("me.firstPassword", values); reload(); }));

export const loginPage = () => layout("Welcome back", "Sign in to manage your screens and people.", form([
  field("email", "Email or username", input({ autocomplete: "username", autocapitalize: "none", spellcheck: "false", autofocus: true })),
  secret("password", "Password", { autocomplete: "current-password" }),
], "Sign in", async values => { await send("/api/admin", "auth.login", values); reload(); }, passkeyButton()));

const passkeyButton = () => hasPasskeys() && button("Use a passkey", { mark: "key", onclick: busy(async () => { await usePasskey(); reload(); }) });

const codeInput = () => input({ autocomplete: "one-time-code", autofocus: true, maxlength: 20, class: "code-input", spellcheck: "false" });
const signOut = async () => { await send("/api/admin", "auth.logout"); reload(); };

export const codePage = () => layout("Two-step verification", "Enter the 6-digit code from your authenticator app, or a recovery code.", form([
  field("code", "Code", codeInput()),
], "Continue", async values => { await send("/api/admin", "auth.verify", values); reload(); }, [passkeyButton(), button("Back", { onclick: signOut })]));

/** Someone followed an invitation or a reset link. */
export async function linkPage(token) {
  try {
    const { kind, email, name } = await send("/api/admin", "auth.link", { token });
    const invited = kind === "invite";
    return layout(invited ? "Join the dashboard" : "Choose a new password", `For ${email}`, form([
      invited && field("name", "Your name", input({ value: name, maxlength: 80, autocomplete: "name" })),
      h("input", { type: "email", value: email, autocomplete: "username", hidden: true, readonly: true }),
      secret("password", "Password", {}, PASSWORD_HINT),
    ], invited ? "Join" : "Save password", async values => {
      await send("/api/admin", "auth.accept", { ...values, token });
      if (!invited) toast("Password saved. Sign in with it.");
      reload();
    }));
  } catch (error) {
    return layout("This link does not work", error.message, button("Go to sign-in", { kind: "primary", onclick: reload }));
  }
}

/** A QR code as one SVG path. */
export function qrImage(text, label) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let d = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
  return svg("svg", { viewBox: `-3 -3 ${n + 6} ${n + 6}`, class: "qr", role: "img", "aria-label": label, "shape-rendering": "crispEdges" }, svg("path", { d, fill: "#151515" }));
}

/** The steps that turn two-step verification on. Calls `done` at the end. */
export async function mfaSteps(done) {
  const holder = h("div", {});
  const { secret: key, uri } = await api("me.mfaBegin");
  holder.append(h("ol", { class: "steps" }, h("li", {}, "Scan this with an authenticator app, such as Google Authenticator or 1Password."), h("li", {}, "Enter the code the app shows.")),
    qrImage(uri, "QR code for the authenticator app"), h("details", {}, h("summary", {}, "Cannot scan it? Type this key instead"), secretBox(key.match(/.{4}/g).join(" "))),
    form([field("code", "Code from the app", codeInput())], "Turn on", async values => {
      const { codes } = await api("me.mfaEnable", values);
      holder.replaceChildren(h("h3", {}, "Save your recovery codes"), h("p", {}, "Each one signs you in once if you lose your phone. They are not shown again."),
        h("ul", { class: "codes" }, codes.map(code => h("li", {}, h("code", {}, code)))),
        h("div", { class: "actions" }, button("I saved them", { kind: "primary", onclick: done }), button("Download", { mark: "download", onclick: () => saveCsv("recovery-codes.csv", codes.map(code => [code])) })));
    }));
  return holder;
}

export async function mfaPage() {
  let steps;
  try {
    steps = await mfaSteps(reload);
  } catch (error) {
    steps = h("p", { class: "error" }, error.message);
  }
  return layout("Protect your account", "Your organisation requires two-step verification.", [steps, h("button", { type: "button", class: "text", onclick: signOut }, "Sign out")]);
}

let asking = null;
/** Resolves to true once the password was confirmed, false when dismissed. */
export function askPassword() {
  return asking ??= new Promise(resolve => {
    let confirmed = false;
    const body = form([secret("password", "Password", { autocomplete: "current-password", autofocus: true })], "Confirm", async (values, node) => {
      try {
        await send("/api/admin", "me.confirm", values);
      } catch (error) {
        return showError(node, error);
      }
      confirmed = true;
      box.close();
    });
    const box = dialog("Confirm it is you", [h("p", {}, "This is a sensitive change. Enter your password to continue."), body], { onclose: () => { asking = null; resolve(confirmed); } });
  });
}
