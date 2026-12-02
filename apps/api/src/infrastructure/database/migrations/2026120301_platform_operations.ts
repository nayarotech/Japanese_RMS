/**
 * Platform operations for the FORRES Admin UI (Phase 2B).
 *
 * 1. Restaurant-scoped account access. `users` are GLOBAL (one person can own several restaurants), so disabling a
 *    `users` row would lock that person out of every restaurant. Access to ONE restaurant is the membership, so the
 *    status lives on `location_memberships`: a disabled membership cannot log in or authenticate, everything else of
 *    that person (other restaurants) is untouched. Nothing is deleted (orders, receipts and audit keep their actor ids).
 * 2. Branch subscription suspension. `subscriptions.status = 'suspended'` already disables every gated feature for
 *    that branch (entitlement policy). These columns record when/why and which status to restore on reactivation, so
 *    a trial is not silently turned into a paid 'active' subscription.
 *
 * rp_platform gets column-level UPDATE on the membership status only (no INSERT/DELETE of memberships).
 */
import { type Kysely, sql } from "kysely";
import { roleNames } from "./roles.js";

export async function up(db: Kysely<unknown>): Promise<void> {
  const { platform } = roleNames();
  await sql
    .raw(
      `
ALTER TABLE app.location_memberships
  ADD COLUMN status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  ADD COLUMN disabled_at     timestamptz,
  ADD COLUMN disabled_reason text CHECK (char_length(disabled_reason) BETWEEN 3 AND 500),
  ADD CONSTRAINT location_memberships_disabled_ck CHECK ((status = 'disabled') = (disabled_at IS NOT NULL));

ALTER TABLE app.subscriptions
  ADD COLUMN suspended_at             timestamptz,
  ADD COLUMN suspended_reason         text CHECK (char_length(suspended_reason) BETWEEN 3 AND 500),
  ADD COLUMN status_before_suspension text CHECK (status_before_suspension IN ('trial', 'active', 'past_due'));

GRANT UPDATE (status, disabled_at, disabled_reason) ON app.location_memberships TO ${platform};
`,
    )
    .execute(db);
}

export function down(): Promise<void> {
  return Promise.reject(
    new Error("Forward-only migrations: restore from backup or write a new migration."),
  );
}
