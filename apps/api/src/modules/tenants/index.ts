/**
 * tenants: restaurant (tenant) lifecycle status, read on the restaurant side.
 *
 * Suspension enforcement primitive (audit B-14): every entry point that starts NEW restaurant activity checks
 * `isTenantActive` inside its tenant transaction: staff authentication (every request and socket revalidation),
 * guest QR authentication and joins, and the online storefront. Reads of existing records (customer order tracking)
 * and the records themselves are untouched. Status changes are platform operations (modules/platform-admin).
 */
import type { Tx } from "../../infrastructure/database/db.js";
import type { TenantStatus } from "../../infrastructure/database/schema.js";
import { AppError } from "../../shared/errors/app-error.js";

export const tenantInactive = () =>
  new AppError(403, "tenant_inactive", "This restaurant account is not active");

/** Requires a tenant transaction (RLS). Unknown tenant = not active (fail closed). */
export async function getTenantStatus(tx: Tx, tenantId: string): Promise<TenantStatus | null> {
  const row = await tx
    .selectFrom("tenants")
    .select("status")
    .where("id", "=", tenantId)
    .executeTakeFirst();
  return row?.status ?? null;
}

export async function isTenantActive(tx: Tx, tenantId: string): Promise<boolean> {
  return (await getTenantStatus(tx, tenantId)) === "active";
}

export async function assertTenantActive(tx: Tx, tenantId: string): Promise<void> {
  if (!(await isTenantActive(tx, tenantId))) throw tenantInactive();
}
