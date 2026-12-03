/**
 * Restaurant-owner invitations issued by FORRES (copy-link delivery for the pilot; email is a later phase).
 *
 * - 256-bit random token; only its SHA-256 hash is stored; the link is returned ONCE to the issuing operator and
 *   never stored, logged, audited or listed. A lost link is replaced by issuing a new invitation.
 * - One open invitation per branch + email: issuing a new one revokes (supersedes) the previous one.
 * - Expires after INVITATION_TTL_HOURS (default 72 h); single use (redeemed by the restaurant-side identity module).
 * - The invitation is bound to tenant + branch + email + role; the redeemer cannot choose any of them.
 */
import { serverNow } from "../../../app/deps.js";
import { Errors } from "../../../shared/errors/app-error.js";
import type { PlatformContext } from "../../../shared/types/access-context.js";
import {
  type IssuedInvitation,
  createInvitation,
  publicInvitation,
} from "../../identity/application/links.js";
import { recordPlatformAudit } from "./audit.js";
import { requirePlatformPermission } from "./guards.js";
import { platformServices, type PlatformDeps } from "./auth.js";

// The link mechanics are shared with owner-issued staff invitations (identity/application/links.ts).
export {
  type IssuedInvitation,
  activationUrl,
  createInvitation,
  passwordResetUrl,
  publicInvitation,
  restaurantAppUrl,
} from "../../identity/application/links.js";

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
      issuedBy: { kind: "platform", id: ctx.operatorId },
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
