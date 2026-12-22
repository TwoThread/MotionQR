// What each dashboard role may do. The server checks this on every call; the
// client gets the list only to hide what would be refused anyway.
const READ = ["overview", "screens.read", "people.read", "rules.read", "activity.read"];
const PERMISSIONS = {
  viewer: READ,
  operator: [...READ, "people.write", "lockdown"],
  admin: [...READ, "people.write", "lockdown", "screens.write", "rules.write", "team.read", "team.write", "audit.read"],
  owner: [...READ, "people.write", "lockdown", "screens.write", "rules.write", "team.read", "team.write", "audit.read", "settings.write"],
};
export const ROLES = Object.keys(PERMISSIONS);
export const permissionsOf = role => PERMISSIONS[role] ?? [];
export const can = (role, permission) => permissionsOf(role).includes(permission);

/** Owners manage everyone. Admins manage operators and viewers, never their peers. */
export const mayManage = (role, other) => role === "owner" || (role === "admin" && ["operator", "viewer"].includes(other));
