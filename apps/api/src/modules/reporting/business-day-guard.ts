/**
 * Business-day guard: no write may silently change a CLOSED business day.
 *
 * Every write that changes a day's figures (cash payments, dine-in item voids, opening a dining session, placing an
 * online order) calls `assertBusinessDayOpen` inside its own transaction. It makes sure the day's `business_days` row
 * exists and holds it FOR SHARE until commit; closing a day takes the same row FOR UPDATE. Under READ COMMITTED this
 * serializes the two in both directions:
 *   - a writer that got its share lock first finishes before the close reads the figures (so it is counted);
 *   - a writer that comes after the close commits sees `closed` and is refused with 409 business_day_closed.
 * Writers never block each other (share locks are compatible). The row is created with INSERT .. ON CONFLICT DO NOTHING,
 * which waits for a concurrent creator, so even the very first write of a day cannot slip past a close.
 *
 * The instant is the DATABASE transaction time (`now()`), the same clock that stamps `payments.created_at` and the
 * other rows the report reads, so a guarded write is always attributed to the day it was checked against.
 * Leaf module: imports no business module, so payments/orders/tables/online-orders can all use it without cycles.
 */
import { sql } from "kysely";
import type { Tx } from "../../infrastructure/database/db.js";
import { Errors } from "../../shared/errors/app-error.js";
import { type BusinessDayRules, businessDateOf, cutoffMinutesOf } from "./domain/business-day.js";

export interface BranchScope {
  tenantId: string;
  locationId: string;
}

/** The branch's business-day rules plus the database transaction time. */
export async function branchClock(
  tx: Tx,
  locationId: string,
): Promise<{ rules: BusinessDayRules; now: Date }> {
  const row = await tx
    .selectFrom("locations")
    .select(["time_zone", "business_day_cutoff", sql<Date>`now()`.as("now")])
    .where("id", "=", locationId)
    .executeTakeFirst();
  if (!row) throw Errors.notFound("branch");
  return {
    rules: { timeZone: row.time_zone, cutoffMinutes: cutoffMinutesOf(row.business_day_cutoff) },
    now: row.now,
  };
}

/** Creates the day's row if it does not exist yet (status open). Waits for a concurrent creator. */
export async function ensureBusinessDay(tx: Tx, scope: BranchScope, date: string): Promise<void> {
  await tx
    .insertInto("business_days")
    .values({ tenant_id: scope.tenantId, location_id: scope.locationId, business_date: date })
    .onConflict((oc) => oc.columns(["location_id", "business_date"]).doNothing())
    .execute();
}

/**
 * Refuses the write if the business day of `at` (default: now) is closed; otherwise holds that day open until the
 * caller's transaction ends. Returns the business date the write belongs to.
 */
export async function assertBusinessDayOpen(
  tx: Tx,
  scope: BranchScope,
  at?: Date,
): Promise<string> {
  const { rules, now } = await branchClock(tx, scope.locationId);
  const date = businessDateOf(at ?? now, rules);
  await ensureBusinessDay(tx, scope, date);
  const day = await tx
    .selectFrom("business_days")
    .select("status")
    .where("location_id", "=", scope.locationId)
    .where("business_date", "=", date)
    .forShare()
    .executeTakeFirstOrThrow();
  if (day.status === "closed")
    throw Errors.conflict(
      "business_day_closed",
      "This business day is closed. The owner must reopen it before anything is changed.",
      { businessDate: date },
    );
  return date;
}
