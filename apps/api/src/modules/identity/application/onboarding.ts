/**
 * Restaurant-side redemption of one-time links (runtime role, existing identity model; no separate owner login).
 *
 * Invitations (issued by FORRES for owners; later by owners for staff):
 * - The token arrives in a POST body (the link carries it in the URL fragment, never in a request path), is looked up
 *   by SHA-256 hash, and is consumed with a conditional UPDATE, so two concurrent redemptions cannot both succeed.
 * - The invitation fixes tenant, branch, email and role. A NEW email creates the account with the chosen password; an
 *   EXISTING account must prove itself with its current password (nobody can attach someone else's account) and only
 *   gains the membership. An existing membership at that branch is refused (no duplicates).
 * Password reset:
 * - Single use, short-lived; sets a new Argon2id hash, clears lockout, revokes every staff session of that user (and
 *   their sockets) and any other open reset link.
 * Errors for unknown / expired / used / revoked links are identical (no oracle), and lookups are rate limited.
 */
import type { AppDeps } from "../../../app/deps.js";
import { serverNow } from "../../../app/deps.js";
import { type Tx, withTenantTransaction } from "../../../infrastructure/database/db.js";
import { sha256 } from "../../../infrastructure/security/tokens.js";
import { AppError, Errors } from "../../../shared/errors/app-error.js";
import { hashPassword, passwordPolicyProblem, verifyPassword } from "./passwords.js";

const LINK_RE = /^[A-Za-z0-9_-]{43}$/;
const UNIQUE_VIOLATION = "23505";

export const linkInvalid = () =>
  new AppError(404, "link_invalid", "This link is invalid or has expired");

interface Meta {
  ip: string | null;
  requestId: string;
}

async function audit(
  tx: Tx,
  row: {
    tenantId: string;
    locationId: string | null;
    userId: string;
    action: string;
    targetType: string;
    targetId: string;
    metadata: Record<string, unknown>;
  },
  meta: Meta,
): Promise<void> {
  await tx
    .insertInto("audit_events")
    .values({
      tenant_id: row.tenantId,
      location_id: row.locationId,
      actor_type: "staff",
      actor_id: row.userId,
      action: row.action,
      target_type: row.targetType,
      target_id: row.targetId,
      metadata: row.metadata,
      request_id: meta.requestId,
      ip: meta.ip,
    })
    .execute();
}

async function findOpenInvitation(deps: AppDeps, token: string) {
  if (!LINK_RE.test(token)) return null;
  return (
    (await deps.db
      .selectFrom("user_invitations")
      .select(["id", "tenant_id", "location_id", "email", "role", "display_name", "expires_at"])
      .where("token_hash", "=", sha256(token))
      .where("accepted_at", "is", null)
      .where("revoked_at", "is", null)
      .where("expires_at", ">", serverNow(deps))
      .executeTakeFirst()) ?? null
  );
}

export async function lookupInvitation(deps: AppDeps, token: string) {
  const inv = await findOpenInvitation(deps, token);
  if (!inv) throw linkInvalid();
  const accountExists = await deps.db
    .selectFrom("users")
    .select("id")
    .where((eb) => eb(eb.fn("lower", ["email"]), "=", inv.email.toLowerCase()))
    .executeTakeFirst();
  return withTenantTransaction(deps.db, { tenantId: inv.tenant_id }, async (tx) => {
    const place = await tx
      .selectFrom("locations as l")
      .innerJoin("tenants as t", "t.id", "l.tenant_id")
      .select(["l.name as branchName", "t.name as restaurantName", "t.status"])
      .where("l.id", "=", inv.location_id)
      .executeTakeFirst();
    if (place?.status !== "active") throw linkInvalid();
    return {
      restaurantName: place.restaurantName,
      branchName: place.branchName,
      email: inv.email,
      role: inv.role,
      displayName: inv.display_name,
      accountExists: Boolean(accountExists),
      expiresAt: inv.expires_at,
    };
  });
}

export async function acceptInvitation(
  deps: AppDeps,
  token: string,
  input: { password: string; displayName?: string | null | undefined },
  meta: Meta,
): Promise<{ email: string; accountCreated: boolean; locationId: string }> {
  const inv = await findOpenInvitation(deps, token);
  if (!inv) throw linkInvalid();
  const now = serverNow(deps);
  return withTenantTransaction(deps.db, { tenantId: inv.tenant_id }, async (tx) => {
    // Lock the still-open invitation first: a concurrent redemption waits here, then (Postgres re-checks the WHERE
    // after the lock) finds nothing. It is marked accepted, with its user, in one UPDATE further down.
    const open = await tx
      .selectFrom("user_invitations")
      .select("id")
      .where("id", "=", inv.id)
      .where("accepted_at", "is", null)
      .where("revoked_at", "is", null)
      .where("expires_at", ">", now)
      .forUpdate()
      .executeTakeFirst();
    if (!open) throw linkInvalid();
    const tenant = await tx
      .selectFrom("tenants")
      .select("status")
      .where("id", "=", inv.tenant_id)
      .executeTakeFirst();
    if (tenant?.status !== "active")
      throw new AppError(403, "tenant_inactive", "This restaurant account is not active");

    const existing = await tx
      .selectFrom("users")
      .select(["id", "status", "password_hash"])
      .where((eb) => eb(eb.fn("lower", ["email"]), "=", inv.email.toLowerCase()))
      .forUpdate()
      .executeTakeFirst();
    let userId: string;
    if (existing) {
      // Existing account (e.g. the owner of another restaurant): prove ownership, never overwrite the password.
      const ok =
        existing.status === "active" &&
        (await verifyPassword(existing.password_hash, input.password));
      if (!ok)
        throw new AppError(
          401,
          "invalid_credentials",
          "Enter the current password of this account",
        );
      userId = existing.id;
    } else {
      const problem = passwordPolicyProblem(input.password, inv.email);
      if (problem) throw Errors.validation({ password: problem });
      const displayName =
        input.displayName?.trim() || inv.display_name || inv.email.split("@")[0] || inv.email;
      const created = await tx
        .insertInto("users")
        .values({
          email: inv.email,
          password_hash: await hashPassword(input.password),
          display_name: displayName.slice(0, 80),
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      userId = created.id;
    }
    try {
      await tx
        .insertInto("location_memberships")
        .values({
          tenant_id: inv.tenant_id,
          location_id: inv.location_id,
          user_id: userId,
          role: inv.role,
        })
        .execute();
    } catch (err) {
      if ((err as { code?: string }).code === UNIQUE_VIOLATION)
        throw Errors.conflict("already_member", "This account already has access to this branch");
      throw err;
    }
    await tx
      .updateTable("user_invitations")
      .set({ accepted_at: now, accepted_user_id: userId })
      .where("id", "=", inv.id)
      .execute();
    await audit(
      tx,
      {
        tenantId: inv.tenant_id,
        locationId: inv.location_id,
        userId,
        action: "invitation.accepted",
        targetType: "user_invitation",
        targetId: inv.id,
        metadata: { role: inv.role, accountCreated: !existing },
      },
      meta,
    );
    return { email: inv.email, accountCreated: !existing, locationId: inv.location_id };
  });
}

async function findOpenReset(deps: AppDeps, token: string) {
  if (!LINK_RE.test(token)) return null;
  return (
    (await deps.db
      .selectFrom("password_reset_tokens as r")
      .innerJoin("users as u", "u.id", "r.user_id")
      .select(["r.id", "r.user_id", "r.tenant_id", "u.email", "u.status"])
      .where("r.token_hash", "=", sha256(token))
      .where("r.used_at", "is", null)
      .where("r.revoked_at", "is", null)
      .where("r.expires_at", ">", serverNow(deps))
      .executeTakeFirst()) ?? null
  );
}

/** Masked email so the person can recognise the account without the link revealing it in full. */
function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 1)}${"*".repeat(Math.max(local.length - 1, 1))}@${domain}`;
}

export async function lookupPasswordReset(deps: AppDeps, token: string) {
  const r = await findOpenReset(deps, token);
  if (r?.status !== "active") throw linkInvalid();
  return { emailHint: maskEmail(r.email) };
}

export async function completePasswordReset(
  deps: AppDeps,
  token: string,
  password: string,
  meta: Meta,
): Promise<{ revokedSessions: number }> {
  const r = await findOpenReset(deps, token);
  if (r?.status !== "active") throw linkInvalid();
  const problem = passwordPolicyProblem(password, r.email);
  if (problem) throw Errors.validation({ password: problem });
  const passwordHash = await hashPassword(password);
  const now = serverNow(deps);
  const run = async (tx: Tx) => {
    const consumed = await tx
      .updateTable("password_reset_tokens")
      .set({ used_at: now })
      .where("id", "=", r.id)
      .where("used_at", "is", null)
      .where("revoked_at", "is", null)
      .where("expires_at", ">", now)
      .returning("id")
      .executeTakeFirst();
    if (!consumed) throw linkInvalid();
    await tx
      .updateTable("users")
      .set({ password_hash: passwordHash, failed_login_count: 0, locked_until: null })
      .where("id", "=", r.user_id)
      .execute();
    const sessions = await tx
      .updateTable("staff_sessions")
      .set({ revoked_at: now })
      .where("user_id", "=", r.user_id)
      .where("revoked_at", "is", null)
      .returning("id")
      .execute();
    await tx
      .updateTable("password_reset_tokens")
      .set({ revoked_at: now })
      .where("user_id", "=", r.user_id)
      .where("used_at", "is", null)
      .where("revoked_at", "is", null)
      .execute();
    if (r.tenant_id)
      await audit(
        tx,
        {
          tenantId: r.tenant_id,
          locationId: null,
          userId: r.user_id,
          action: "auth.password_reset_completed",
          targetType: "user",
          targetId: r.user_id,
          metadata: { sessionsRevoked: sessions.length },
        },
        meta,
      );
    return sessions.map((s) => s.id);
  };
  const revoked = r.tenant_id
    ? await withTenantTransaction(deps.db, { tenantId: r.tenant_id }, run)
    : await deps.db.transaction().execute(run);
  for (const id of revoked) deps.realtime?.disconnectStaffSession(id);
  return { revokedSessions: revoked.length };
}
