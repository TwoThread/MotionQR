import { api } from "./api.js";
import { mfaSteps } from "./auth.js";
import { h } from "./dom.js";
import { avatar, button, busy, codeTime, count, dialog, field, form, input, pageHead, select, tag, toast, toggle } from "./ui.js";
import { ROLES } from "./page-team.js";

const password = (name, label, autocomplete, hint) => field(name, label, input({ type: "password", autocomplete, maxlength: 128 }), hint);

function account({ me, recoveryLeft, restart }) {
  const turnOn = busy(async () => {
    let finished = false;
    const steps = await mfaSteps(() => { finished = true; box.close(); });
    const box = dialog("Two-step verification", steps, { onclose: () => (finished || steps.querySelector(".codes")) && restart() });
  });
  const turnOff = () => { const box = dialog("Turn off two-step verification?", [h("p", {}, "Your password alone will be enough to sign in."), form([password("password", "Password", "current-password")], "Turn off", async values => { await api("me.mfaDisable", values); box.close(); restart(); })]); };
  const change = () => { const box = dialog("Change password", form([password("current", "Current password", "current-password"), password("password", "New password", "new-password", "At least 12 characters.")], "Save", async values => { await api("me.password", values); box.close(); toast("Password changed. Other devices were signed out."); })); };
  return h("section", { class: "card" }, h("h2", {}, "Your account"), h("div", { class: "who large" }, avatar(me.name, 56), h("span", {}, h("strong", {}, me.name), h("small", {}, `${me.email} · ${ROLES[me.role][0]}`))),
    h("div", { class: "line" }, h("div", {}, h("strong", {}, "Two-step verification "), me.mfa ? tag("On", "good") : tag("Off", "warn"), h("small", {}, me.mfa ? `${count(recoveryLeft, "recovery code")} left` : "A code from your phone, on top of the password")), me.mfa ? button("Turn off", { onclick: turnOff }) : button("Turn on", { kind: "primary", onclick: turnOn })),
    h("div", { class: "line" }, h("div", {}, h("strong", {}, "Password"), h("small", {}, "Changing it signs out your other devices")), button("Change", { onclick: change })),
    h("div", { class: "line" }, h("div", {}, h("strong", {}, "Other devices"), h("small", {}, "Ends every session except this one")), button("Sign out everywhere", { onclick: busy(async () => { await api("me.signOutEverywhere"); toast("Other devices were signed out"); }) })));
}

export async function settingsPage(ctx) {
  const parts = [account(ctx)];
  if (ctx.can("settings.write")) {
    const settings = await api("settings.get");
    const zones = Intl.supportedValuesOf?.("timeZone") ?? [settings.zone];
    parts.push(h("section", { class: "card" }, h("h2", {}, "Organisation"), form([
      field("org", "Name", input({ value: settings.org, maxlength: 80 }), "Shown on screens and phone passes."),
      field("zone", "Time zone", select([...new Set([settings.zone, ...zones])].map(name => [name, name.replaceAll("_", " ")]), settings.zone), "Access hours follow this clock."),
      field("retentionDays", "Keep the entry log for", select([[30, "30 days"], [90, "90 days"], [180, "180 days"], [365, "1 year"]], settings.retentionDays), "Older entries are deleted when new ones arrive."),
      codeTime(settings.codeSeconds),
      h("div", { class: "field", "data-field": "requireMfa" }, toggle("requireMfa", "Require two-step verification", settings.requireMfa, "Everyone on the team must turn it on to continue."), h("p", { class: "error" })),
    ], "Save", async values => {
      await api("settings.save", { org: values.org, zone: values.zone, retentionDays: Number(values.retentionDays), codeSeconds: values.codeSeconds ? Number(values.codeSeconds) : null, requireMfa: values.requireMfa === "on" });
      toast("Settings saved");
      ctx.restart();
    })));
  }
  return [pageHead("Settings", "Your account and the organisation."), h("div", { class: "settings" }, parts)];
}
