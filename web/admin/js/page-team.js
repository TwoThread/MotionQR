import { api } from "./api.js";
import { h } from "./dom.js";
import { linkDialog } from "./page-screens.js";
import { ago, avatar, button, confirmDialog, count, dateTime, dialog, field, form, input, pageHead, select, table, tag, toast, toggle, busy } from "./ui.js";

export const ROLES = { owner: ["Owner", "Everything, including API keys and settings"], admin: ["Admin", "Screens, designs, people, rules, operators and viewers"], operator: ["Operator", "Adds and edits people, can start a lockdown"], viewer: ["Viewer", "Looks, changes nothing"] };
const manageable = me => (me.role === "owner" ? ["owner", "admin", "operator", "viewer"] : ["operator", "viewer"]);
const roleSelect = (me, value) => select(manageable(me).map(role => [role, `${ROLES[role][0]}: ${ROLES[role][1]}`]), value);
const adminLink = token => `${location.origin}/admin#link=${token}`;

function invite(ctx) {
  const box = dialog("Invite to the team", form([field("name", "Name", input({ maxlength: 80, autofocus: true })), field("email", "Email", input({ type: "email", maxlength: 160 })), field("role", "Role", roleSelect(ctx.me, "operator"))], "Create invitation", async values => {
    const { token, seconds } = await api("team.invite", values);
    box.close();
    linkDialog("Invitation", `Send this link to ${values.name}. They choose their own password.`, adminLink(token), seconds);
    ctx.refresh();
  }));
}

function edit(admin, ctx) {
  const reset = () => {
    const ask = dialog("Reset link", form([h("p", {}, `${admin.name} chooses a new password. They are signed out everywhere and their passkeys are removed.`), toggle("clearMfa", "Also turn off their two-step verification", false, "Only if they lost their phone and recovery codes, and you are sure it is them.")], "Create link", async values => {
      const { token, seconds } = await api("team.reset", { id: admin.id, clearMfa: values.clearMfa === "on" });
      ask.close();
      linkDialog("Reset link", `Send this link to ${admin.name}.`, adminLink(token), seconds);
    }));
  };
  const box = dialog(admin.name, [h("div", { class: "strip" }, h("span", {}, admin.email), button("Reset password", { mark: "key", onclick: reset })), form([field("role", "Role", roleSelect(ctx.me, admin.role)), field("status", "Status", select([["active", "Active"], ["suspended", "Suspended, cannot sign in"]], admin.status), "Saving signs them out everywhere.")], "Save", async values => {
    await api("team.save", { ...values, id: admin.id, rev: admin.rev });
    box.close();
    toast("Saved");
    ctx.refresh();
  }, button("Remove", { kind: "quiet-danger", onclick: () => confirmDialog(`Remove ${admin.name}?`, "They are signed out at once and cannot sign in again.", "Remove", async () => { await api("team.delete", { id: admin.id }); box.close(); ctx.refresh(); }) }))]);
}

export async function teamPage(ctx) {
  const { admins, invites } = await api("team.list"), { me } = ctx, may = admin => admin.id !== me.id && manageable(me).includes(admin.role);
  return [pageHead("Team", `${count(admins.length, "person", "people")} can sign in to this dashboard.`, button("Invite", { mark: "plus", kind: "primary", onclick: () => invite(ctx) })),
    h("div", { class: "card" }, table("Team", [["Name", admin => h("span", { class: "who" }, avatar(admin.name, 36), h("span", {}, admin.name, admin.id === me.id && " (you)", h("small", {}, admin.email)))], ["Role", ({ role }) => ROLES[role][0]], ["Two-step", ({ mfa }) => (mfa ? tag("On", "good") : tag("Off", "warn"))], ["Last sign-in", ({ lastLoginAt }) => (lastLoginAt ? ago(lastLoginAt) : "Never")], ["Status", ({ status }) => (status === "active" ? tag("Active", "good") : tag("Suspended", "bad"))], ["", admin => may(admin) && button("Manage", { "aria-label": `Manage ${admin.name}`, onclick: () => edit(admin, ctx) }), "end"]], admins)),
    invites.length ? h("section", { class: "card" }, h("h2", {}, "Open invitations"), table("Open invitations", [["Email", ({ email }) => email], ["Role", ({ role }) => ROLES[role][0]], ["Invited by", ({ by }) => by], ["Ends", ({ expiresAt }) => dateTime(expiresAt)], ["", item => manageable(me).includes(item.role) && button("Cancel", { "aria-label": `Cancel the invitation of ${item.email}`, onclick: busy(async () => { await api("team.uninvite", { id: item.id }); ctx.refresh(); }) }), "end"]], invites)) : "",
    h("section", { class: "card" }, h("h2", {}, "Roles"), h("dl", { class: "roles" }, Object.values(ROLES).map(([name, text]) => h("div", {}, h("dt", {}, name), h("dd", {}, text)))))];
}
