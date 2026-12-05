/**
 * Issuing restaurant-side one-time links: account invitations and password resets. ONE implementation for both
 * issuers, FORRES operators (platform-admin) and restaurant owners (staff management), so both get the same security:
 *
 * - 256-bit random token; only its SHA-256 hash is stored. The link is returned ONCE to the issuer and never stored,
 *   logged, audited or listed. A lost link is replaced by issuing a new one.
 * - The token travels in the URL FRAGMENT (`/invite#<token>`): browsers never send it to any server.
 * - Invitations: one open invitation per branch + email (issuing again revokes, i.e. supersedes, the previous one);
 *   bound to tenant + branch + email + role (the redeemer cannot choose any of them); expire after
 *   INVITATION_TTL_HOURS; redeemed single-use by `onboarding.ts`.
 * - Resets: short-lived (PASSWORD_RESET_TTL_MINUTES), single use; issuing one revokes the user's other open links.
 *
 * Callers authorize and audit; these functions only write the rows inside the caller's transaction.
 */
import type { AppConfig } from "@restaurant-platform/config";
import type { Kysely } from "kysely";
import type { Database, StaffRole } from "../../../infrastructure/database/schema.js";
import { newLinkToken, sha256 } from "../../../infrastructure/security/tokens.js";
import { Errors } from "../../../shared/errors/app-error.js";

/** Kysely instance or transaction of either the runtime or the platform role. */
type LinkTx = Kysely<Database>;

export interface LinkIssuer {
  kind: "platform" | "staff";
  /** Operator id (platform) or the issuing staff user's id. */
  id: string;
}

/** Base URL of the restaurant app for one-time links (activation, password reset). */
export function restaurantAppUrl(config: AppConfig): string {
  return config.RESTAURANT_APP_URL ?? config.APP_PUBLIC_ORIGINS[0] ?? "";
}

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

/** The issued invitation as returned to the issuer (without internal bookkeeping). */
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

/** Inserts an invitation inside the caller's transaction (provisioning, a platform issue, or an owner's issue). */
export async function createInvitation(
  tx: LinkTx,
  config: AppConfig,
  now: Date,
  args: {
    tenantId: string;
    locationId: string;
    email: string;
    role: StaffRole;
    displayName: string | null;
    issuedBy: LinkIssuer;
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
      token_hash: sha256(token),
      tenant_id: args.tenantId,
      location_id: args.locationId,
      email,
      role: args.role,
      display_name: args.displayName,
      issued_by_kind: args.issuedBy.kind,
      issued_by_id: args.issuedBy.id,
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

/** Inserts a password-reset link (revoking the user's other open ones) inside the caller's transaction. */
export async function createPasswordResetLink(
  tx: LinkTx,
  config: AppConfig,
  now: Date,
  args: { userId: string; tenantId: string; issuedBy: LinkIssuer },
): Promise<{ resetTokenId: string; resetUrl: string; expiresAt: string }> {
  await tx
    .updateTable("password_reset_tokens")
    .set({ revoked_at: now })
    .where("user_id", "=", args.userId)
    .where("used_at", "is", null)
    .where("revoked_at", "is", null)
    .execute();
  const token = newLinkToken();
  const expiresAt = new Date(now.getTime() + config.PASSWORD_RESET_TTL_MINUTES * 60_000);
  const row = await tx
    .insertInto("password_reset_tokens")
    .values({
      token_hash: sha256(token),
      user_id: args.userId,
      tenant_id: args.tenantId,
      issued_by_kind: args.issuedBy.kind,
      issued_by_id: args.issuedBy.id,
      expires_at: expiresAt,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return {
    resetTokenId: row.id,
    resetUrl: passwordResetUrl(config, token),
    expiresAt: expiresAt.toISOString(),
  };
}
