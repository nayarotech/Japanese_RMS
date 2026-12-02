import type { PlatformRole, StaffRole } from "../../infrastructure/database/schema.js";

/** Built server-side from an authenticated staff session. Never from client-supplied IDs. */
export interface StaffContext {
  kind: "staff";
  sessionId: string;
  userId: string;
  displayName: string;
  tenantId: string;
  locationId: string;
  role: StaffRole;
  permissions: ReadonlySet<string>;
  requestId: string;
  ip: string | null;
}

/** Built server-side from a guest (QR) session cookie. Bound to exactly one table session. */
export interface GuestContext {
  kind: "guest";
  guestSessionId: string;
  tenantId: string;
  locationId: string;
  tableSessionId: string;
  requestId: string;
  ip: string | null;
}

/**
 * An anonymous online-ordering customer (no account). Before submission it is identified by nothing; afterwards only
 * by a revocable, expiring order-tracking token that is scoped to exactly ONE online order.
 */
export interface CustomerContext {
  kind: "customer";
  tenantId: string;
  locationId: string;
  onlineOrderId: string | null;
  trackingTokenId: string | null;
  requestId: string;
  ip: string | null;
}

/**
 * A FORRES platform operator, built server-side from a platform session (never from a staff session). `mfaVerified`
 * is false only between the password step and the TOTP step; such a context can do nothing but finish MFA or log out.
 */
export interface PlatformContext {
  kind: "platform";
  sessionId: string;
  operatorId: string;
  email: string;
  displayName: string;
  role: PlatformRole;
  permissions: ReadonlySet<string>;
  mfaVerified: boolean;
  reauthAt: Date | null;
  /** "cli" when the provisioning CLI authenticated this operator (same services, same permissions). */
  channel: "api" | "cli";
  requestId: string;
  ip: string | null;
  userAgent: string | null;
}
