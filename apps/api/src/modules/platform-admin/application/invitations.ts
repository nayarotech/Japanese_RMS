/**
 * Restaurant-owner invitations issued by FORRES (copy-link delivery for the pilot; email is a later phase).
 *
 * - 256-bit random token; only its SHA-256 hash is stored; the link is returned ONCE to the issuing operator and
 *   never stored, logged, audited or listed. A lost link is replaced by issuing a new invitation.
 * - One open invitation per branch + email: issuing a new one revokes (supersedes) the previous one.
 * - Expires after INVITATION_TTL_HOURS (default 72 h); single use (redeemed by the restaurant-side identity module).
 * - The invitation is bound to tenant + branch + email + role; the redeemer cannot choose any of them.
 */
import type { AppConfig } from "@restaurant-platform/config";
import { serverNow } from "../../../app/deps.js";
import type { StaffRole } from "../../../infrastructure/database/schema.js";
import { Errors } from "../../../shared/errors/app-error.js";
import type { PlatformContext } from "../../../shared/types/access-context.js";
import { linkTokenHash, newLinkToken } from "../security/secrets.js";
import { type PlatformTx, recordPlatformAudit } from "./audit.js";
import { requirePlatformPermission } from "./guards.js";
import { platformServices, type PlatformDeps } from "./auth.js";

/** Base URL of the restaurant app for one-time links (activation, password reset). */
export function restaurantAppUrl(config: AppConfig): string {
  return config.RESTAURANT_APP_URL ?? config.APP_PUBLIC_ORIGINS[0] ?? "";
}

/** The token travels in the URL FRAGMENT: browsers never send it to any server, so it cannot reach access logs. */
export function activationUrl(config: AppConfig, token: string): string {
  return `${restaurantAppUrl(config)}/invite#${token}`;
}
export function passwordResetUrl(config: AppConfig, token: string): string {
  return `${restaurantAppUrl(config)}/reset-password#${token}`;
}

export interface IssuedInvitation {
  invitationId: string;
  email: string;
  role: StaffRole;
  expiresAt: string;
  /** One-time secret: present only in the response that created it. */
  activationUrl: string | null;
}

/** The issued invitation as returned to the operator (without internal bookkeeping). */
export function publicInvitation(
  inv: IssuedInvitation & { supersededIds: string[] },
): IssuedInvitation {
  return {
    invitationId: inv.invitationId,
    email: inv.email,
    role: inv.role,
    expiresAt: inv.expiresAt,
    activationUrl: inv.activationUrl,
  };
}

/** Inserts an invitation inside the caller's transaction (provisioning or a standalone issue). */
export async function createInvitation(
  tx: PlatformTx,
  config: AppConfig,
  now: Date,
  args: {
    tenantId: string;
    locationId: string;
    email: string;
    role: StaffRole;
    displayName: string | null;
    issuedById: string;
  },
): Promise<IssuedInvitation & { supersededIds: string[] }> {
  const email = args.email.trim();
  const member = await tx
    .selectFrom("location_memberships as m")
    .innerJoin("users as u", "u.id", "m.user_id")
    .select("u.id")
    .where("m.location_id", "=", args.locationId)
    .where((eb) => eb(eb.fn("lower", ["u.email"]), "=", email.toLowerCase()))
    .executeTakeFirst();
  if (member)
    throw Errors.conflict("already_member", "This person already has an account at this branch");
  const superseded = await tx
    .updateTable("user_invitations")
    .set({ revoked_at: now })
    .where("location_id", "=", args.locationId)
    .where((eb) => eb(eb.fn("lower", ["email"]), "=", email.toLowerCase()))
    .where("accepted_at", "is", null)
    .where("revoked_at", "is", null)
    .returning("id")
    .execute();
  const token = newLinkToken();
  const expiresAt = new Date(now.getTime() + config.INVITATION_TTL_HOURS * 3_600_000);
  const row = await tx
    .insertInto("user_invitations")
    .values({
      token_hash: linkTokenHash(token),
      tenant_id: args.tenantId,
      location_id: args.locationId,
      email,
      role: args.role,
      display_name: args.displayName,
      issued_by_kind: "platform",
      issued_by_id: args.issuedById,
      expires_at: expiresAt,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return {
    invitationId: row.id,
    email,
    role: args.role,
    expiresAt: expiresAt.toISOString(),
    activationUrl: activationUrl(config, token),
    supersededIds: superseded.map((s) => s.id),
  };
}

/** Issues (or re-issues) an owner invitation for an existing branch of a restaurant. */
export async function issueOwnerInvitation(
  deps: PlatformDeps,
  ctx: PlatformContext,
  tenantId: string,
  input: { locationId: string; email: string; displayName?: string | null | undefined },
): Promise<IssuedInvitation> {
  requirePlatformPermission(ctx, "accounts.invite");
  const { db } = platformServices(deps);
  const now = serverNow(deps);
  return db.transaction().execute(async (tx) => {
    const location = await tx
      .selectFrom("locations as l")
      .innerJoin("tenants as t", "t.id", "l.tenant_id")
      .select(["l.id", "t.status"])
      .where("l.id", "=", input.locationId)
      .where("l.tenant_id", "=", tenantId)
      .executeTakeFirst();
    if (!location) throw Errors.notFound("branch");
    if (location.status === "closed")
      throw Errors.conflict("restaurant_closed", "Restaurant is closed");
    const inv = await createInvitation(tx, deps.config, now, {
      tenantId,
      locationId: input.locationId,
      email: input.email,
      role: "owner",
      displayName: input.displayName ?? null,
      issuedById: ctx.operatorId,
    });
    await recordPlatformAudit(tx, ctx, {
      action: "platform.invitation.issued",
      targetType: "user_invitation",
      targetId: inv.invitationId,
      tenantId,
      locationId: input.locationId,
      after: {
        email: inv.email,
        role: inv.role,
        expiresAt: inv.expiresAt,
        superseded: inv.supersededIds,
      },
    });
    return publicInvitation(inv);
  });
}

export async function revokeInvitation(
  deps: PlatformDeps,
  ctx: PlatformContext,
  invitationId: string,
): Promise<void> {
  requirePlatformPermission(ctx, "accounts.invite");
  const { db } = platformServices(deps);
  const now = serverNow(deps);
  await db.transaction().execute(async (tx) => {
    const inv = await tx
      .updateTable("user_invitations")
      .set({ revoked_at: now })
      .where("id", "=", invitationId)
      .where("accepted_at", "is", null)
      .where("revoked_at", "is", null)
      .returning(["id", "tenant_id", "location_id", "email"])
      .executeTakeFirst();
    if (!inv) throw Errors.notFound("open invitation");
    await recordPlatformAudit(tx, ctx, {
      action: "platform.invitation.revoked",
      targetType: "user_invitation",
      targetId: inv.id,
      tenantId: inv.tenant_id,
      locationId: inv.location_id,
      after: { email: inv.email },
    });
  });
}
