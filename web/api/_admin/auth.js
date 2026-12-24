// Dashboard accounts: sign-in, sessions, two-step verification.
//
// A session is 32 random bytes in an HttpOnly cookie; the store keeps only
// its hash. It ends after 30 idle minutes, after 12 hours, and at once when
// the account is suspended, changes role or password, or signs out everywhere
// (each of those raises the account's `epoch`).
//
// A browser that signed in fully is remembered by a second cookie. It proves
// nothing by itself. It gives that browser its own count of wrong attempts, so
// a stranger who keeps guessing cannot lock the owner out, and it is how a
// sign-in from a new browser is noticed.
import { checkPassword, hashPassword, matchTotp, newId, newRecoveryCodes, newToken, newTotpSecret, readablePassword, seal, sha256, unseal } from "./crypto.js";
import { all, audit, auditFailure, exclusive, get, need, put, remove, settings } from "./data.js";
import { Refusal, invalid, missing } from "./errors.js";
import { clearLimit, cookie, limit, setCookie } from "./http.js";
import { ALGORITHMS, checkPasskey, newChallenge, readNewPasskey, siteOf } from "./passkeys.js";
import { one, run } from "./redis.js";
import { mayManage, permissionsOf } from "./roles.js";
import { email, password, text, typed } from "./validate.js";

const COOKIE = "__Host-mqadmin", KNOWN = "__Host-mqknown", KNOWN_S = 180 * 86400, MOST_KNOWN = 20, MOST_PASSKEYS = 10;
const IDLE_S = 30 * 60, ABSOLUTE_MS = 12 * 3600e3, SUDO_MS = 10 * 60e3, HALF_S = 5 * 60;
export const INVITE_S = 48 * 3600, RESET_S = 3600;

const saveSession = (hash, session, seconds) => one("SET", `session:${hash}`, JSON.stringify(session), "EX", seconds);
/** Only a session that is still there: one that was just signed out must not come back. */
const updateSession = (hash, session, seconds) => one("SET", `session:${hash}`, JSON.stringify(session), "EX", seconds, "XX");

async function startSession(ctx, admin, stage) {
  if (ctx.session) await one("DEL", `session:${ctx.session.hash}`); // never keep an id from before signing in
  const token = newToken(), now = Date.now();
  const session = { admin: admin.id, epoch: admin.epoch, stage, since: now, seen: now, sudo: stage === "full" ? now : 0 };
  await saveSession(sha256(token), session, stage === "full" ? IDLE_S : HALF_S);
  setCookie(ctx.res, COOKIE, token, ABSOLUTE_MS / 1000);
}

/** Put the session and its account on `ctx`, when there is a valid one. */
export async function loadSession(ctx) {
  const token = cookie(ctx.req, COOKIE);
  if (!token) return;
  const hash = sha256(token);
  const found = await one("GET", `session:${hash}`);
  if (!found) return;
  const session = { ...JSON.parse(found), hash };
  const admin = await get("admins", session.admin);
  const now = Date.now();
  if (!admin || admin.status !== "active" || admin.epoch !== session.epoch || now - session.since > ABSOLUTE_MS) {
    await one("DEL", `session:${hash}`);
    return;
  }
  Object.assign(ctx, { session, admin });
  if (session.stage === "full" && now - session.seen > 60e3) {
    const { hash: _, ...rest } = session;
    await updateSession(hash, { ...rest, seen: now }, IDLE_S);
  }
}

/** The password must have been given in the last ten minutes, or in the last `ms`. */
export function needSudo({ session }, ms = SUDO_MS) {
  if (Date.now() - session.sudo > ms) throw new Refusal(403, "reauth");
}

// ---- browsers that signed in before ----

const browserOf = ({ req }) => {
  const token = cookie(req, KNOWN);
  return token && /^[\w-]{43}$/.test(token) ? sha256(token) : null;
};
const knows = (admin, browser) => Boolean(browser && admin?.browsers?.some(({ id }) => id === browser));

/** The account with this browser on its list. Sets the cookie when it has none. */
function remember(ctx, admin) {
  let browser = browserOf(ctx);
  if (!browser) {
    const token = newToken();
    browser = sha256(token);
    setCookie(ctx.res, KNOWN, token, KNOWN_S);
  }
  const others = (admin.browsers ?? []).filter(({ id, at }) => id !== browser && at > Date.now() - KNOWN_S * 1000);
  return { ...admin, browsers: [{ id: browser, at: Date.now() }, ...others].slice(0, MOST_KNOWN) };
}

/** Write down a completed sign-in and start the session. `how`: "", "recovery" or "passkey". */
async function signIn(ctx, admin, how = "") {
  const known = knows(admin, browserOf(ctx));
  const saved = await exclusive(async () => put("admins", { ...remember(ctx, await need("admins", admin.id)), lastLoginAt: Date.now() }));
  await startSession(ctx, saved, "full");
  await audit(saved, known ? "login" : "login.new", "", how, ctx.ip);
}

const signOutEverywhere = admin => ({ ...admin, epoch: admin.epoch + 1, browsers: [] });
async function saveAndContinue(ctx, admin) {
  await startSession(ctx, await put("admins", remember(ctx, admin)), "full");
}

export const publicAdmin = ({ id, email: mail, name, role, status, totp, passkeys = [], createdAt, lastLoginAt, rev }) =>
  ({ id, email: mail, name, role, status, mfa: Boolean(totp), passkeys: passkeys.length, createdAt, lastLoginAt, rev });

export const newAdmin = async ({ mail, name, role, secret }) => ({
  id: newId(), email: mail, name, role, status: "active", password: await hashPassword(secret),
  mustChange: false, totp: null, totpStep: 0, recovery: [], epoch: 1, createdAt: Date.now(), lastLoginAt: null,
});

/**
 * Make a link secret for value.id. Only its hash is stored, and it works once.
 * The one made before for the same id stops working.
 */
export async function makeLink(kind, value, seconds) {
  await dropLink(kind, value.id);
  const token = newToken(), hash = sha256(token);
  await run(["SET", `${kind}:${hash}`, JSON.stringify(value), "EX", seconds], ["SET", `link:${kind}:${value.id}`, hash, "EX", seconds]);
  return token;
}
/** Take back a link that was not used yet. */
export async function dropLink(kind, id) {
  const hash = await one("GETDEL", `link:${kind}:${id}`);
  if (hash) await one("DEL", `${kind}:${hash}`);
}

/** A link gives no more than its maker could give now. Those from the server itself have no maker. */
async function makerStands({ by }, role) {
  if (!by) return true;
  const maker = await get("admins", by);
  return maker?.status === "active" && mayManage(maker.role, role);
}
/** The account that a reset link is for, while nothing about it has changed since. */
async function resetTarget(reset) {
  const admin = reset && (await get("admins", reset.id));
  return admin && admin.epoch === reset.epoch && (await makerStands(reset, admin.role)) ? admin : null;
}
async function openInvite(link) {
  const invite = link && (await get("invites", link.id));
  return invite && (await makerStands({ by: invite.byId }, invite.role)) ? invite : null;
}
const linkKey = (kind, input) => `${kind}:${sha256(typed(input, "token"))}`;
export const takeLink = async (kind, input) => JSON.parse((await one("GETDEL", linkKey(kind, input))) ?? "null");
const peekLink = async (kind, input) => JSON.parse((await one("GET", linkKey(kind, input))) ?? "null");
const badLink = () => new Refusal(410, "link_expired");

async function spendCode(admin, code) {
  if (/^\d{6}$/.test(code)) {
    const step = matchTotp(unseal(admin.totp, admin.id), code, admin.totpStep);
    return step ? { ...admin, totpStep: step } : null;
  }
  const hash = sha256(code.toUpperCase());
  return admin.recovery.includes(hash) ? { ...admin, recovery: admin.recovery.filter(other => other !== hash) } : null;
}

// ---- the first account ----

/**
 * With no accounts yet, make the owner "admin" with a random password and
 * write it to the server's log, which only the site's operator can read. It
 * must be replaced at the first sign-in. If it got lost before that, the next
 * deployment makes a new one.
 */
async function firstOwner() {
  const release = process.env.VERCEL_DEPLOYMENT_ID ?? "local";
  const waiting = JSON.parse((await one("GET", "first-owner")) ?? "null");
  if (waiting ? waiting.release === release : await one("HLEN", "admins")) return;
  await exclusive(async () => {
    const now = JSON.parse((await one("GET", "first-owner")) ?? "null");
    const known = now && (await get("admins", now.id));
    if (now ? now.release === release || !known : await one("HLEN", "admins")) return;
    const secret = readablePassword();
    const owner = known ? { ...signOutEverywhere(known), password: await hashPassword(secret) }
      : { ...(await newAdmin({ mail: "admin", name: "Admin", role: "owner", secret })), mustChange: true };
    await put("admins", owner);
    await one("SET", "first-owner", JSON.stringify({ id: owner.id, release }));
    await audit(owner, "setup");
    console.log(`Dashboard owner created. Username: admin  Password: ${secret}  (choose a new one at the first sign-in)`);
  });
}

// ---- before signing in ----

export const openOps = {
  async "auth.state"(ctx) {
    const { admin, session } = ctx;
    if (!admin) {
      await firstOwner();
      return { stage: "login" };
    }
    if (session.stage !== "full") return { stage: "mfa" };
    if (admin.mustChange) return { stage: "new_password" };
    const { org, zone, requireMfa } = await settings();
    return { stage: requireMfa && !admin.totp ? "mfa_setup" : "in", me: publicAdmin(admin), recoveryLeft: admin.recovery.length, permissions: permissionsOf(admin.role), org, zone };
  },

  async "auth.login"(ctx) {
    const { input, ip, net } = ctx;
    const mail = text(input, "email", { max: 160 }).toLowerCase(), secret = typed(input, "password");
    const admin = (await all("admins")).find(other => other.email === mail), browser = browserOf(ctx);
    // A browser that signed in before has its own count. Others: per network
    // and account, per network, and per account from everywhere.
    const own = knows(admin, browser) ? `login-known:${sha256(`${browser}|${mail}`)}` : `login:${sha256(`${net}|${mail}`)}`;
    if (!knows(admin, browser)) {
      await limit(`login-ip:${net}`, 40, 900);
      await limit(`login-account:${sha256(mail)}`, 60, 3600);
    }
    await limit(own, 8, 900);
    const right = await checkPassword(secret, admin?.password);
    if (!right || admin.status !== "active") {
      await auditFailure(admin ?? { id: null, name: mail }, "login.failed", ip); // for unknown addresses too, so both take as long
      throw new Refusal(401, "bad_login");
    }
    await clearLimit(own);
    if (admin.totp) {
      await startSession(ctx, admin, "mfa");
      return;
    }
    await signIn(ctx, admin);
  },

  async "auth.verify"(ctx) {
    const { admin, session, input, ip } = ctx;
    if (session?.stage !== "mfa") throw new Refusal(401, "signed_out");
    const code = typed(input, "code").replace(/\s/g, "");
    // Whoever gets here has the password. Six digits must hold against that
    // for years, so there is also a count for the day.
    const browser = browserOf(ctx), count = `${admin.id}:${knows(admin, browser) ? browser : "new"}`;
    await limit(`mfa:${count}`, 10, 900);
    await limit(`mfa-day:${count}`, 30, 86400);
    const ok = await exclusive(async () => {
      const spent = await spendCode(await need("admins", admin.id), code);
      if (spent) await put("admins", spent);
      return Boolean(spent);
    });
    if (!ok) {
      await auditFailure(admin, "mfa.failed", ip);
      throw invalid("code", "wrong");
    }
    await run(["DEL", `rate:mfa:${count}`], ["DEL", `rate:mfa-day:${count}`]);
    await signIn(ctx, admin, /^\d{6}$/.test(code) ? "" : "recovery");
  },

  async "auth.link"({ input, net }) {
    await limit(`link:${net}`, 30, 900);
    const invite = await openInvite(await peekLink("invite", input));
    if (invite) return { kind: "invite", email: invite.email, name: invite.name, role: invite.role };
    const admin = await resetTarget(await peekLink("reset", input));
    if (!admin) throw badLink();
    return { kind: "reset", email: admin.email, name: admin.name, role: admin.role };
  },

  /** Choose a password through an invitation or a reset link. */
  async "auth.accept"(ctx) {
    const { input, ip, net } = ctx;
    await limit(`link:${net}`, 30, 900);
    const link = await peekLink("invite", input);
    if (link) {
      const invite = await openInvite(link);
      if (!invite) throw badLink();
      const name = text(input, "name");
      const secret = password(input, { name, email: invite.email });
      return exclusive(async () => {
        if (!(await takeLink("invite", input)) || !(await openInvite(link))) throw badLink();
        await remove("invites", invite.id);
        if ((await all("admins")).some(({ email: mail }) => mail === invite.email)) throw badLink();
        const admin = await put("admins", remember(ctx, await newAdmin({ mail: invite.email, name, role: invite.role, secret })));
        await audit(admin, "invite.accepted", "", admin.role, ip);
        await startSession(ctx, admin, "full");
      });
    }
    const reset = await peekLink("reset", input);
    const known = await resetTarget(reset);
    if (!known) throw badLink();
    const hash = await hashPassword(password(input, known));
    await exclusive(async () => {
      if (!(await takeLink("reset", input)) || !(await resetTarget(reset))) throw badLink();
      const admin = signOutEverywhere(await need("admins", known.id));
      await put("admins", { ...admin, password: hash, mustChange: false, ...(reset.clearMfa && { totp: null, recovery: [], passkeys: [] }) });
      await audit(admin, "password.reset", "", "", ip);
    });
    // Sign in afterwards as usual, so two-step verification still applies.
  },

  async "auth.passkeyBegin"({ net, req }) {
    await limit(`passkey:${net}`, 60, 900);
    return { challenge: await newChallenge("sign-in"), rpId: siteOf(req).id };
  },

  /** Sign in with a passkey alone. Every refusal looks the same. */
  async "auth.passkey"(ctx) {
    const { input, ip, net, req } = ctx;
    await limit(`passkey:${net}`, 60, 900);
    const holds = ({ passkeys = [] }) => passkeys.find(({ id }) => id === input.id);
    const admin = (await all("admins")).find(holds);
    const count = await checkPasskey(input, admin && holds(admin), "sign-in", siteOf(req));
    if (count === null || admin.status !== "active" || !admin.totp) {
      await auditFailure(admin ?? { id: null, name: "" }, "passkey.failed", ip);
      throw new Refusal(401, "bad_passkey");
    }
    // Devices that count their signatures never go back. Two copies of one key would.
    const fresh = await exclusive(async () => {
      const now = await need("admins", admin.id), passkey = holds(now);
      if (!passkey || (count || passkey.count ? count <= passkey.count : false)) return false;
      await put("admins", { ...now, passkeys: now.passkeys.map(other => (other === passkey ? { ...passkey, count, usedAt: Date.now() } : other)) });
      return true;
    });
    if (!fresh) {
      await audit(admin, "passkey.copied", "", "", ip);
      throw new Refusal(401, "bad_passkey");
    }
    await signIn(ctx, admin, "passkey");
  },

  async "auth.logout"({ session, res }) {
    if (session) await one("DEL", `session:${session.hash}`);
    setCookie(res, COOKIE, "", 0);
  },
};

// ---- the signed-in person's own account ----

async function confirmPassword({ admin, input, ip }, field = "password") {
  await limit(`confirm:${admin.id}`, 8, 900);
  if (!(await checkPassword(typed(input, field), admin.password))) {
    await auditFailure(admin, "confirm.failed", ip);
    throw invalid(field, "wrong");
  }
  await clearLimit(`confirm:${admin.id}`);
}

export const ownOps = {
  /** Replaces the password from the log. Only right after signing in with it. */
  async "me.firstPassword"(ctx) {
    needSudo(ctx);
    const { admin, input, ip } = ctx;
    if (!admin.mustChange) throw new Refusal(409, "conflict");
    const name = text(input, "name");
    const hash = await hashPassword(password(input, { name, email: admin.email }));
    await exclusive(async () => {
      await saveAndContinue(ctx, { ...signOutEverywhere(await need("admins", admin.id)), name, password: hash, mustChange: false });
      await one("DEL", "first-owner");
    });
    await audit({ ...admin, name }, "password.changed", "", "", ip);
  },

  async "me.confirm"(ctx) {
    await confirmPassword(ctx);
    const { hash, ...session } = ctx.session;
    await updateSession(hash, { ...session, sudo: Date.now() }, IDLE_S);
  },

  async "me.password"(ctx) {
    const { admin, input, ip } = ctx;
    await confirmPassword(ctx, "current");
    const hash = await hashPassword(password(input, admin));
    await exclusive(async () => saveAndContinue(ctx, { ...signOutEverywhere(await need("admins", admin.id)), password: hash }));
    await audit(admin, "password.changed", "", "", ip);
  },

  async "me.mfaBegin"(ctx) {
    needSudo(ctx);
    const { admin } = ctx;
    if (admin.totp) throw new Refusal(409, "conflict");
    const secret = newTotpSecret();
    await one("SET", `mfa-new:${admin.id}`, seal(secret, admin.id), "EX", 600);
    const { org } = await settings();
    return { secret, uri: `otpauth://totp/${encodeURIComponent(`${org}:${admin.email}`)}?secret=${secret}&issuer=${encodeURIComponent(org)}` };
  },

  async "me.mfaEnable"(ctx) {
    needSudo(ctx);
    const { admin, input, ip } = ctx;
    await limit(`mfa:${admin.id}`, 10, 900);
    const sealed = await one("GET", `mfa-new:${admin.id}`);
    if (!sealed) throw new Refusal(410, "link_expired");
    const step = matchTotp(unseal(sealed, admin.id), typed(input, "code").replace(/\s/g, ""));
    if (!step) throw invalid("code", "wrong");
    const codes = newRecoveryCodes();
    await exclusive(async () => saveAndContinue(ctx, { ...signOutEverywhere(await need("admins", admin.id)), totp: sealed, totpStep: step, recovery: codes.map(sha256) }));
    await run(["DEL", `mfa-new:${admin.id}`], ["DEL", `rate:mfa:${admin.id}`]);
    await audit(admin, "mfa.enabled", "", "", ip);
    return { codes };
  },

  async "me.mfaDisable"(ctx) {
    const { admin, ip } = ctx;
    await confirmPassword(ctx);
    await exclusive(async () => saveAndContinue(ctx, { ...signOutEverywhere(await need("admins", admin.id)), totp: null, recovery: [], passkeys: [] }));
    await audit(admin, "mfa.disabled", "", "", ip);
  },

  "me.passkeys": async ({ admin }) => ({ passkeys: (admin.passkeys ?? []).map(({ id, name, createdAt, usedAt }) => ({ id, name, createdAt, usedAt })) }),

  /** Passkeys come on top of an authenticator app, so that losing a device locks nobody out. */
  async "me.passkeyBegin"(ctx) {
    needSudo(ctx);
    const { admin, req } = ctx, { passkeys = [] } = admin;
    if (!admin.totp) throw new Refusal(409, "mfa_first");
    if (passkeys.length >= MOST_PASSKEYS) throw new Refusal(409, "too_many");
    const { org } = await settings();
    return { challenge: await newChallenge(`add:${admin.id}`), rpId: siteOf(req).id, org, userId: Buffer.from(admin.id).toString("base64url"), email: admin.email, name: admin.name, algorithms: ALGORITHMS, known: passkeys.map(({ id }) => id) };
  },

  async "me.passkeyAdd"(ctx) {
    needSudo(ctx);
    const { admin, input, ip, req } = ctx;
    const name = text(input, "name", { max: 40 });
    const passkey = await readNewPasskey(input, `add:${admin.id}`, siteOf(req));
    if (!passkey) throw new Refusal(400, "bad_passkey");
    await exclusive(async () => {
      const now = await need("admins", admin.id), { passkeys = [] } = now;
      if (!now.totp) throw new Refusal(409, "mfa_first");
      if (passkeys.length >= MOST_PASSKEYS) throw new Refusal(409, "too_many");
      if ((await all("admins")).some(other => other.passkeys?.some(({ id }) => id === passkey.id))) throw new Refusal(409, "conflict");
      await put("admins", { ...now, passkeys: [...passkeys, { ...passkey, name, createdAt: Date.now(), usedAt: null }] });
    });
    await audit(admin, "passkey.added", name, "", ip);
  },

  async "me.passkeyRemove"(ctx) {
    needSudo(ctx);
    const { admin, input, ip } = ctx;
    const gone = await exclusive(async () => {
      const now = await need("admins", admin.id), found = now.passkeys?.find(({ id }) => id === input.id);
      if (found) await put("admins", { ...now, passkeys: now.passkeys.filter(other => other !== found) });
      return found;
    });
    if (!gone) throw missing();
    await audit(admin, "passkey.removed", gone.name, "", ip);
  },

  async "me.signOutEverywhere"(ctx) {
    await exclusive(async () => saveAndContinue(ctx, signOutEverywhere(await need("admins", ctx.admin.id))));
    await audit(ctx.admin, "signed_out_everywhere", "", "", ctx.ip);
  },
};
