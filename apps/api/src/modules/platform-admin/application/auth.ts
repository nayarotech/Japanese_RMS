/**
 * Platform operator authentication: password (Argon2id) THEN mandatory TOTP, server-side revocable sessions (token
 * hashes only), lockout, per-session MFA attempt cap, step-up re-authentication, one-time setup links.
 *
 * Sessions
 * - After the password step the session is PENDING (5 minutes, `mfa_verified_at` NULL): it can only complete MFA or
 *   log out. Every other route refuses it.
 * - After TOTP (or a recovery code) the session token is ROTATED (no fixation) and gets the platform idle/absolute
 *   expiry (default 15 min / 8 h). Login counts as a fresh re-authentication.
 * Lockout
 * - Password failures and MFA failures both count; MAX_FAILED_ATTEMPTS locks the operator for LOCKOUT_MINUTES.
 * - A pending session is revoked after MFA_ATTEMPTS_PER_SESSION wrong codes.
 * Setup / recovery
 * - Operators are created by the bootstrap CLI with a one-time setup link. Setup sets the password AND enrols TOTP in
 *   one step (an operator is never active with a password only) and returns recovery codes exactly once.
 */
import type { AppDeps } from "../../../app/deps.js";
import { serverNow } from "../../../app/deps.js";
import type { Db } from "../../../infrastructure/database/db.js";
import { newSessionToken, sha256 } from "../../../infrastructure/security/tokens.js";
import { AppError, Errors } from "../../../shared/errors/app-error.js";
import type { PlatformContext } from "../../../shared/types/access-context.js";
import {
  hashPassword,
  passwordPolicyProblem,
  verifyDummy,
  verifyPassword,
} from "../../identity/application/passwords.js";
import { REAUTH_WINDOW_MINUTES, platformPermissionsFor } from "../domain/permissions.js";
import {
  LINK_TOKEN_RE,
  type SecretBox,
  linkTokenHash,
  newRecoveryCodes,
  recoveryCodeHash,
} from "../security/secrets.js";
import { newTotpSecret, otpauthUri, verifyTotp } from "../security/totp.js";
import { type PlatformTx, recordPlatformAudit } from "./audit.js";

export const MAX_FAILED_ATTEMPTS = 5;
export const LOCKOUT_MINUTES = 15;
export const MFA_ATTEMPTS_PER_SESSION = 5;
export const PENDING_SESSION_MINUTES = 5;
const TOUCH_INTERVAL_MS = 60_000;

export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
  requestId: string;
  channel?: "api" | "cli";
}

/** What platform use cases need: never the restaurant (app-role) database. The API and the CLI both provide it. */
export type PlatformDeps = Pick<AppDeps, "config" | "platform" | "limits" | "realtime" | "clock">;

export interface PlatformServices {
  db: Db;
  secrets: SecretBox;
}

/** The platform plane exists only when enabled; otherwise every platform route is "not found". */
export function platformServices(deps: PlatformDeps): PlatformServices {
  if (!deps.platform) throw Errors.notFound("route");
  return deps.platform;
}

const invalidCredentials = () =>
  new AppError(401, "invalid_credentials", "Invalid email or password");
const invalidCode = () => new AppError(401, "invalid_mfa_code", "Invalid authentication code");
const invalidSetupLink = () =>
  new AppError(404, "setup_link_invalid", "This setup link is invalid or has expired");
export const reauthRequired = () =>
  new AppError(403, "reauth_required", "Re-enter your password and authentication code", {
    windowMinutes: REAUTH_WINDOW_MINUTES,
  });

const operatorAad = (operatorId: string) => `platform-operator:${operatorId}`;
const setupAad = (setupTokenId: string) => `platform-setup:${setupTokenId}`;

// ---------------------------------------------------------------- setup (first enrolment, CLI recovery)

async function openSetupToken(tx: PlatformTx, token: string, now: Date, lock: boolean) {
  if (!LINK_TOKEN_RE.test(token)) return null;
  let q = tx
    .selectFrom("platform_operator_setup_tokens as t")
    .innerJoin("platform_operators as o", "o.id", "t.operator_id")
    .select([
      "t.id",
      "t.purpose",
      "t.pending_mfa_secret_enc",
      "o.id as operator_id",
      "o.email",
      "o.display_name",
      "o.role",
      "o.status",
    ])
    .where("t.token_hash", "=", linkTokenHash(token))
    .where("t.used_at", "is", null)
    .where("t.revoked_at", "is", null)
    .where("t.expires_at", ">", now)
    .where("o.status", "<>", "disabled");
  if (lock) q = q.forUpdate("t");
  return (await q.executeTakeFirst()) ?? null;
}

/** Step 1: validates the setup link and offers a fresh TOTP secret (shown once, to be scanned). */
export async function beginOperatorSetup(
  deps: PlatformDeps,
  token: string,
  meta: RequestMeta,
): Promise<{
  operator: { email: string; displayName: string; role: string };
  totp: { secret: string; otpauthUri: string };
}> {
  const { db, secrets } = platformServices(deps);
  const now = serverNow(deps);
  return db.transaction().execute(async (tx) => {
    const row = await openSetupToken(tx, token, now, true);
    if (!row) throw invalidSetupLink();
    const secret = newTotpSecret();
    await tx
      .updateTable("platform_operator_setup_tokens")
      .set({ pending_mfa_secret_enc: secrets.seal(secret, setupAad(row.id)) })
      .where("id", "=", row.id)
      .execute();
    await recordPlatformAudit(
      tx,
      { kind: "system", requestId: meta.requestId },
      {
        action: "platform.operator.setup_started",
        operatorId: row.operator_id,
        targetType: "platform_operator",
        targetId: row.operator_id,
        after: { purpose: row.purpose },
      },
    );
    return {
      operator: { email: row.email, displayName: row.display_name, role: row.role },
      totp: { secret, otpauthUri: otpauthUri(secret, row.email, deps.config.PLATFORM_TOTP_ISSUER) },
    };
  });
}

/**
 * Step 2: password + a valid code from the offered secret. Consumes the link, activates the operator with BOTH factors,
 * revokes every existing session of that operator (recovery case) and returns new recovery codes ONCE.
 */
export async function completeOperatorSetup(
  deps: PlatformDeps,
  input: { token: string; password: string; code: string },
  meta: RequestMeta,
): Promise<{ recoveryCodes: string[] }> {
  const { db, secrets } = platformServices(deps);
  const now = serverNow(deps);
  const result = await db.transaction().execute(async (tx) => {
    const row = await openSetupToken(tx, input.token, now, true);
    if (!row?.pending_mfa_secret_enc) return { error: invalidSetupLink() };
    const problem = passwordPolicyProblem(input.password, row.email);
    if (problem) return { error: Errors.validation({ password: problem }) };
    const secret = secrets.open(row.pending_mfa_secret_enc, setupAad(row.id));
    const step = verifyTotp(secret, input.code, now, null);
    if (step === null) return { error: invalidCode() };

    await tx
      .updateTable("platform_operator_setup_tokens")
      .set({ used_at: now })
      .where("id", "=", row.id)
      .execute();
    await tx
      .updateTable("platform_operators")
      .set({
        password_hash: await hashPassword(input.password),
        mfa_secret_enc: secrets.seal(secret, operatorAad(row.operator_id)),
        mfa_enrolled_at: now,
        mfa_last_used_step: String(step),
        status: "active",
        failed_login_count: 0,
        locked_until: null,
        updated_at: now,
      })
      .where("id", "=", row.operator_id)
      .execute();
    const codes = newRecoveryCodes();
    await tx
      .deleteFrom("platform_recovery_codes")
      .where("operator_id", "=", row.operator_id)
      .execute();
    await tx
      .insertInto("platform_recovery_codes")
      .values(codes.map((c) => ({ operator_id: row.operator_id, code_hash: recoveryCodeHash(c) })))
      .execute();
    await tx
      .updateTable("platform_sessions")
      .set({ revoked_at: now })
      .where("operator_id", "=", row.operator_id)
      .where("revoked_at", "is", null)
      .execute();
    await recordPlatformAudit(
      tx,
      { kind: "system", requestId: meta.requestId },
      {
        action: "platform.operator.setup_completed",
        operatorId: row.operator_id,
        targetType: "platform_operator",
        targetId: row.operator_id,
        after: { purpose: row.purpose, recoveryCodes: codes.length },
      },
    );
    return { codes };
  });
  if ("error" in result) throw result.error;
  return { recoveryCodes: result.codes };
}

// ---------------------------------------------------------------- login

async function registerFailure(tx: PlatformTx, operatorId: string, now: Date): Promise<void> {
  const row = await tx
    .selectFrom("platform_operators")
    .select("failed_login_count")
    .where("id", "=", operatorId)
    .forUpdate()
    .executeTakeFirstOrThrow();
  const failed = row.failed_login_count + 1;
  const lock = failed >= MAX_FAILED_ATTEMPTS;
  await tx
    .updateTable("platform_operators")
    .set({
      failed_login_count: lock ? 0 : failed,
      ...(lock ? { locked_until: new Date(now.getTime() + LOCKOUT_MINUTES * 60_000) } : {}),
      updated_at: now,
    })
    .where("id", "=", operatorId)
    .execute();
}

/** Password step. Returns a PENDING session token (MFA still required). Errors never reveal whether an email exists. */
export async function platformPasswordLogin(
  deps: PlatformDeps,
  input: { email: string; password: string },
  meta: RequestMeta,
): Promise<{ token: string; sessionId: string; expiresAt: Date }> {
  const { db } = platformServices(deps);
  const now = serverNow(deps);
  const op = await db
    .selectFrom("platform_operators")
    .select(["id", "status", "password_hash", "locked_until"])
    .where((eb) => eb(eb.fn("lower", ["email"]), "=", input.email.toLowerCase()))
    .executeTakeFirst();

  if (!op?.password_hash || op.status !== "active") {
    await verifyDummy(input.password);
    await recordPlatformAudit(
      db,
      { kind: "system", requestId: meta.requestId },
      { action: "platform.auth.login", outcome: "failure", operatorId: op?.id ?? null },
    );
    throw invalidCredentials();
  }
  const locked = op.locked_until !== null && op.locked_until > now;
  const passwordOk = await verifyPassword(op.password_hash, input.password);
  if (locked || !passwordOk) {
    await db.transaction().execute(async (tx) => {
      if (!locked) await registerFailure(tx, op.id, now);
      await recordPlatformAudit(
        tx,
        { kind: "system", requestId: meta.requestId },
        {
          action: "platform.auth.login",
          outcome: locked ? "denied" : "failure",
          operatorId: op.id,
          targetType: "platform_operator",
          targetId: op.id,
          after: { reason: locked ? "locked" : "password" },
        },
      );
    });
    throw invalidCredentials();
  }

  const token = newSessionToken();
  const expiresAt = new Date(now.getTime() + PENDING_SESSION_MINUTES * 60_000);
  const session = await db
    .insertInto("platform_sessions")
    .values({
      token_hash: sha256(token),
      operator_id: op.id,
      last_seen_at: now,
      idle_expires_at: expiresAt,
      absolute_expires_at: expiresAt,
      ip: meta.ip,
      user_agent: meta.userAgent?.slice(0, 300) ?? null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { token, sessionId: session.id, expiresAt };
}

/** Resolves a platform session cookie (pending or verified), or null if missing/expired/revoked/disabled. */
export async function authenticatePlatform(
  deps: PlatformDeps,
  token: string | undefined,
  meta: RequestMeta,
): Promise<PlatformContext | null> {
  if (!token || !deps.platform) return null;
  const { db } = deps.platform;
  const now = serverNow(deps);
  const s = await db
    .selectFrom("platform_sessions as s")
    .innerJoin("platform_operators as o", "o.id", "s.operator_id")
    .select([
      "s.id",
      "s.operator_id",
      "s.last_seen_at",
      "s.absolute_expires_at",
      "s.mfa_verified_at",
      "s.reauth_at",
      "o.email",
      "o.display_name",
      "o.role",
      "o.status",
    ])
    .where("s.token_hash", "=", sha256(token))
    .where("s.revoked_at", "is", null)
    .where("s.idle_expires_at", ">", now)
    .where("s.absolute_expires_at", ">", now)
    .executeTakeFirst();
  if (s?.status !== "active") return null;

  if (s.mfa_verified_at && now.getTime() - s.last_seen_at.getTime() > TOUCH_INTERVAL_MS) {
    const idle = new Date(now.getTime() + deps.config.PLATFORM_SESSION_IDLE_MINUTES * 60_000);
    await db
      .updateTable("platform_sessions")
      .set({
        last_seen_at: now,
        idle_expires_at: idle < s.absolute_expires_at ? idle : s.absolute_expires_at,
      })
      .where("id", "=", s.id)
      .execute();
  }
  return {
    kind: "platform",
    sessionId: s.id,
    operatorId: s.operator_id,
    email: s.email,
    displayName: s.display_name,
    role: s.role,
    permissions: platformPermissionsFor(s.role),
    mfaVerified: s.mfa_verified_at !== null,
    reauthAt: s.reauth_at,
    channel: meta.channel ?? "api",
    requestId: meta.requestId,
    ip: meta.ip,
    userAgent: meta.userAgent,
  };
}

type FactorCheck = { ok: true; method: "totp" | "recovery_code" } | { ok: false };

/** Verifies a TOTP code (replay-protected) or consumes a recovery code (single use), inside `tx`. */
async function checkSecondFactor(
  tx: PlatformTx,
  secrets: SecretBox,
  operatorId: string,
  input: { code?: string | undefined; recoveryCode?: string | undefined },
  now: Date,
): Promise<FactorCheck> {
  const op = await tx
    .selectFrom("platform_operators")
    .select(["mfa_secret_enc", "mfa_last_used_step", "locked_until"])
    .where("id", "=", operatorId)
    .forUpdate()
    .executeTakeFirstOrThrow();
  if (op.locked_until && op.locked_until > now) return { ok: false };
  if (input.code && op.mfa_secret_enc) {
    const secret = secrets.open(op.mfa_secret_enc, operatorAad(operatorId));
    const last = op.mfa_last_used_step === null ? null : Number(op.mfa_last_used_step);
    const step = verifyTotp(secret, input.code, now, last);
    if (step === null) return { ok: false };
    await tx
      .updateTable("platform_operators")
      .set({ mfa_last_used_step: String(step) })
      .where("id", "=", operatorId)
      .execute();
    return { ok: true, method: "totp" };
  }
  if (input.recoveryCode) {
    const used = await tx
      .updateTable("platform_recovery_codes")
      .set({ used_at: now })
      .where("operator_id", "=", operatorId)
      .where("code_hash", "=", recoveryCodeHash(input.recoveryCode))
      .where("used_at", "is", null)
      .returning("id")
      .executeTakeFirst();
    return used ? { ok: true, method: "recovery_code" } : { ok: false };
  }
  return { ok: false };
}

/** MFA step: verifies the second factor of a PENDING session, then rotates the token and upgrades the session. */
export async function verifyPlatformMfa(
  deps: PlatformDeps,
  ctx: PlatformContext,
  input: { code?: string | undefined; recoveryCode?: string | undefined },
): Promise<{ token: string; absoluteExpiresAt: Date; recoveryCodesRemaining: number }> {
  if (ctx.mfaVerified) throw Errors.conflict("mfa_already_verified", "Already verified");
  const { db, secrets } = platformServices(deps);
  const now = serverNow(deps);
  const outcome = await db.transaction().execute(async (tx) => {
    const factor = await checkSecondFactor(tx, secrets, ctx.operatorId, input, now);
    if (!factor.ok) {
      // Failures are COMMITTED (counters, lockout, session revocation) even though the request fails.
      const s = await tx
        .updateTable("platform_sessions")
        .set((eb) => ({ mfa_failed_attempts: eb("mfa_failed_attempts", "+", 1) }))
        .where("id", "=", ctx.sessionId)
        .returning("mfa_failed_attempts")
        .executeTakeFirstOrThrow();
      if (s.mfa_failed_attempts >= MFA_ATTEMPTS_PER_SESSION)
        await tx
          .updateTable("platform_sessions")
          .set({ revoked_at: now })
          .where("id", "=", ctx.sessionId)
          .execute();
      await registerFailure(tx, ctx.operatorId, now);
      await recordPlatformAudit(tx, ctx, {
        action: "platform.auth.mfa",
        outcome: "failure",
        targetType: "platform_operator",
        targetId: ctx.operatorId,
      });
      return null;
    }
    const token = newSessionToken();
    const absoluteExpiresAt = new Date(
      now.getTime() + deps.config.PLATFORM_SESSION_ABSOLUTE_HOURS * 3_600_000,
    );
    const idle = new Date(now.getTime() + deps.config.PLATFORM_SESSION_IDLE_MINUTES * 60_000);
    await tx
      .updateTable("platform_sessions")
      .set({
        token_hash: sha256(token),
        mfa_verified_at: now,
        reauth_at: now,
        mfa_failed_attempts: 0,
        last_seen_at: now,
        idle_expires_at: idle,
        absolute_expires_at: absoluteExpiresAt,
      })
      .where("id", "=", ctx.sessionId)
      .execute();
    await tx
      .updateTable("platform_operators")
      .set({ failed_login_count: 0, locked_until: null, updated_at: now })
      .where("id", "=", ctx.operatorId)
      .execute();
    const remaining = await tx
      .selectFrom("platform_recovery_codes")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("operator_id", "=", ctx.operatorId)
      .where("used_at", "is", null)
      .executeTakeFirstOrThrow();
    await recordPlatformAudit(tx, ctx, {
      action: "platform.auth.login",
      targetType: "platform_operator",
      targetId: ctx.operatorId,
      after: { method: factor.method, recoveryCodesRemaining: Number(remaining.n) },
    });
    return { token, absoluteExpiresAt, recoveryCodesRemaining: Number(remaining.n) };
  });
  if (!outcome) throw invalidCode();
  return outcome;
}

/** Step-up: password + TOTP again. Opens a REAUTH_WINDOW_MINUTES window for sensitive actions. */
export async function reauthenticatePlatform(
  deps: PlatformDeps,
  ctx: PlatformContext,
  input: { password: string; code: string },
): Promise<{ reauthValidUntil: Date }> {
  const { db, secrets } = platformServices(deps);
  const now = serverNow(deps);
  const op = await db
    .selectFrom("platform_operators")
    .select("password_hash")
    .where("id", "=", ctx.operatorId)
    .executeTakeFirstOrThrow();
  const passwordOk = op.password_hash
    ? await verifyPassword(op.password_hash, input.password)
    : false;
  const ok = await db.transaction().execute(async (tx) => {
    const factor = passwordOk
      ? await checkSecondFactor(tx, secrets, ctx.operatorId, { code: input.code }, now)
      : ({ ok: false } as const);
    if (!factor.ok) {
      await registerFailure(tx, ctx.operatorId, now);
      await recordPlatformAudit(tx, ctx, {
        action: "platform.auth.reauth",
        outcome: "failure",
        targetType: "platform_operator",
        targetId: ctx.operatorId,
      });
      return false;
    }
    await tx
      .updateTable("platform_sessions")
      .set({ reauth_at: now })
      .where("id", "=", ctx.sessionId)
      .execute();
    await recordPlatformAudit(tx, ctx, {
      action: "platform.auth.reauth",
      targetType: "platform_operator",
      targetId: ctx.operatorId,
    });
    return true;
  });
  if (!ok) throw invalidCredentials();
  return { reauthValidUntil: new Date(now.getTime() + REAUTH_WINDOW_MINUTES * 60_000) };
}

export function reauthValidUntil(ctx: PlatformContext): Date | null {
  return ctx.reauthAt ? new Date(ctx.reauthAt.getTime() + REAUTH_WINDOW_MINUTES * 60_000) : null;
}

/** Throws 403 reauth_required unless password + TOTP were re-entered within the step-up window. */
export function requireRecentReauth(deps: PlatformDeps, ctx: PlatformContext): void {
  const until = reauthValidUntil(ctx);
  if (!until || until <= serverNow(deps)) throw reauthRequired();
}

export async function platformLogout(deps: PlatformDeps, ctx: PlatformContext): Promise<void> {
  const { db } = platformServices(deps);
  await db.transaction().execute(async (tx) => {
    await tx
      .updateTable("platform_sessions")
      .set({ revoked_at: serverNow(deps) })
      .where("id", "=", ctx.sessionId)
      .execute();
    await recordPlatformAudit(tx, ctx, {
      action: "platform.auth.logout",
      targetType: "platform_operator",
      targetId: ctx.operatorId,
    });
  });
}
