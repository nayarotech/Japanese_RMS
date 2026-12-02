/**
 * Restaurant lifecycle and account recovery actions by FORRES operators.
 *
 * Suspension (audit B-14). This module provides the reusable PRIMITIVE: immediate suspension with a required reason,
 * type-to-confirm and step-up re-authentication. Effects:
 *   - tenant status 'suspended' (+ when and why); every staff session of the restaurant is revoked and its sockets are
 *     disconnected; new logins are refused (tenant_inactive);
 *   - the restaurant-side checks (identity, QR ordering, storefront) refuse NEW activity while suspended;
 *   - NOTHING is deleted or modified: open dining sessions, orders, payments and receipts stay exactly as they are,
 *     online-order tracking keeps working.
 * Whether FORRES suspends immediately or at the end of the business day, and any grace period, is an open business
 * decision (Q10); a scheduled suspension can call this same primitive later.
 *
 * Password-reset links for owners: one-time, 30 minutes, shown once to the issuing operator, never stored in clear.
 */
import { z } from "zod";
import { serverNow } from "../../../app/deps.js";
import { AppError, Errors } from "../../../shared/errors/app-error.js";
import type { PlatformContext } from "../../../shared/types/access-context.js";
import { linkTokenHash, newLinkToken } from "../security/secrets.js";
import { recordPlatformAudit } from "./audit.js";
import { platformServices, requireRecentReauth, type PlatformDeps } from "./auth.js";
import { requirePlatformPermission } from "./guards.js";
import { passwordResetUrl } from "./invitations.js";

export const SuspendInput = z.strictObject({
  reason: z.string().trim().min(3).max(500),
  /** Type-to-confirm: the restaurant's exact name. */
  confirmName: z.string().trim().min(1).max(120),
});
export const ReactivateInput = z.strictObject({ reason: z.string().trim().min(3).max(500) });

/** Revoked staff session ids are returned so the caller can drop their sockets immediately. */
export async function suspendRestaurant(
  deps: PlatformDeps,
  ctx: PlatformContext,
  tenantId: string,
  input: z.infer<typeof SuspendInput>,
): Promise<{ revokedSessions: number }> {
  requirePlatformPermission(ctx, "restaurants.suspend");
  requireRecentReauth(deps, ctx);
  const { db } = platformServices(deps);
  const now = serverNow(deps);
  const revoked = await db.transaction().execute(async (tx) => {
    const t = await tx
      .selectFrom("tenants")
      .select(["id", "name", "status"])
      .where("id", "=", tenantId)
      .forUpdate()
      .executeTakeFirst();
    if (!t) throw Errors.notFound("restaurant");
    if (t.name.trim() !== input.confirmName)
      throw Errors.unprocessable(
        "confirmation_mismatch",
        "Type the restaurant name exactly to confirm",
      );
    if (t.status !== "active")
      throw Errors.conflict("invalid_status", `The restaurant is ${t.status}`);
    await tx
      .updateTable("tenants")
      .set((eb) => ({
        status: "suspended",
        suspended_at: now,
        suspended_reason: input.reason,
        updated_at: now,
        version: eb("version", "+", 1),
      }))
      .where("id", "=", tenantId)
      .execute();
    const sessions = await tx
      .updateTable("staff_sessions")
      .set({ revoked_at: now })
      .where("tenant_id", "=", tenantId)
      .where("revoked_at", "is", null)
      .returning("id")
      .execute();
    await recordPlatformAudit(tx, ctx, {
      action: "platform.restaurant.suspended",
      targetType: "tenant",
      targetId: tenantId,
      tenantId,
      before: { status: "active" },
      after: { status: "suspended", staffSessionsRevoked: sessions.length },
      reason: input.reason,
    });
    return sessions.map((s) => s.id);
  });
  for (const id of revoked) deps.realtime?.disconnectStaffSession(id);
  return { revokedSessions: revoked.length };
}

export async function reactivateRestaurant(
  deps: PlatformDeps,
  ctx: PlatformContext,
  tenantId: string,
  input: z.infer<typeof ReactivateInput>,
): Promise<void> {
  requirePlatformPermission(ctx, "restaurants.suspend");
  requireRecentReauth(deps, ctx);
  const { db } = platformServices(deps);
  const now = serverNow(deps);
  await db.transaction().execute(async (tx) => {
    const t = await tx
      .selectFrom("tenants")
      .select(["id", "status", "suspended_reason"])
      .where("id", "=", tenantId)
      .forUpdate()
      .executeTakeFirst();
    if (!t) throw Errors.notFound("restaurant");
    if (t.status !== "suspended")
      throw Errors.conflict("invalid_status", `The restaurant is ${t.status}`);
    await tx
      .updateTable("tenants")
      .set((eb) => ({
        status: "active",
        suspended_at: null,
        suspended_reason: null,
        updated_at: now,
        version: eb("version", "+", 1),
      }))
      .where("id", "=", tenantId)
      .execute();
    await recordPlatformAudit(tx, ctx, {
      action: "platform.restaurant.reactivated",
      targetType: "tenant",
      targetId: tenantId,
      tenantId,
      before: { status: "suspended", reason: t.suspended_reason },
      after: { status: "active" },
      reason: input.reason,
    });
  });
}

/**
 * One-time password-reset link for a restaurant OWNER (pilot: copy-link delivery). Operators never see or set a
 * password: the owner chooses it through the link, and every existing session of that user is revoked on use.
 */
export async function issueOwnerPasswordResetLink(
  deps: PlatformDeps,
  ctx: PlatformContext,
  userId: string,
): Promise<{ resetUrl: string; expiresAt: string }> {
  requirePlatformPermission(ctx, "accounts.manage");
  await deps.limits.resetLinkIssuePerUser(userId);
  const { db } = platformServices(deps);
  const now = serverNow(deps);
  return db.transaction().execute(async (tx) => {
    const user = await tx
      .selectFrom("users")
      .select(["id", "status"])
      .where("id", "=", userId)
      .executeTakeFirst();
    if (!user) throw Errors.notFound("user");
    if (user.status !== "active")
      throw new AppError(409, "user_disabled", "This account is disabled");
    const ownership = await tx
      .selectFrom("location_memberships")
      .select(["tenant_id", "location_id"])
      .where("user_id", "=", userId)
      .where("role", "=", "owner")
      .orderBy("created_at")
      .limit(1)
      .executeTakeFirst();
    // Platform-issued resets are for restaurant owners only; staff resets belong to the owner (later phase).
    if (!ownership)
      throw Errors.unprocessable("not_an_owner", "Only restaurant owners can be reset by FORRES");
    await tx
      .updateTable("password_reset_tokens")
      .set({ revoked_at: now })
      .where("user_id", "=", userId)
      .where("used_at", "is", null)
      .where("revoked_at", "is", null)
      .execute();
    const token = newLinkToken();
    const expiresAt = new Date(now.getTime() + deps.config.PASSWORD_RESET_TTL_MINUTES * 60_000);
    const row = await tx
      .insertInto("password_reset_tokens")
      .values({
        token_hash: linkTokenHash(token),
        user_id: userId,
        tenant_id: ownership.tenant_id,
        issued_by_kind: "platform",
        issued_by_id: ctx.operatorId,
        expires_at: expiresAt,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await recordPlatformAudit(tx, ctx, {
      action: "platform.password_reset.issued",
      targetType: "user",
      targetId: userId,
      tenantId: ownership.tenant_id,
      locationId: ownership.location_id,
      after: { resetTokenId: row.id, expiresAt: expiresAt.toISOString() },
    });
    return { resetUrl: passwordResetUrl(deps.config, token), expiresAt: expiresAt.toISOString() };
  });
}
