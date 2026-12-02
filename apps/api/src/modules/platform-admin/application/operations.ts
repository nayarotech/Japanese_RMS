/**
 * Phase 2B platform operations: restaurant profile edits, restaurant-scoped owner access, and branch-subscription
 * suspension. Same rules as every platform use case: permission + (where sensitive) step-up, one transaction on
 * rp_platform, an audit event with allow-listed before/after values, nothing deleted.
 */
import { z } from "zod";
import { serverNow } from "../../../app/deps.js";
import { Errors } from "../../../shared/errors/app-error.js";
import type { PlatformContext } from "../../../shared/types/access-context.js";
import { recordPlatformAudit } from "./audit.js";
import { type PlatformDeps, platformServices, requireRecentReauth } from "./auth.js";
import { requirePlatformPermission } from "./guards.js";

const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const phone = z
  .string()
  .trim()
  .regex(/^[0-9+() -]{6,30}$/, "digits, spaces, + ( ) -");

// ---------------------------------------------------------------- restaurant profile

/** Approved editable fields. Status, brand and ids are NOT editable here. `null` clears an optional field. */
export const RestaurantProfileInput = z
  .strictObject({
    version: z.int().min(1),
    name: text(1, 120).optional(),
    legalName: text(1, 200).nullish(),
    contactName: text(1, 80).nullish(),
    contactEmail: z.email().max(254).nullish(),
    contactPhone: phone.nullish(),
    notes: z.string().trim().max(2000).nullish(),
  })
  .refine((v) => Object.keys(v).length > 1, "at least one field to change");
export type RestaurantProfileInput = z.infer<typeof RestaurantProfileInput>;

const PROFILE_COLUMNS = {
  name: "name",
  legalName: "legal_name",
  contactName: "contact_name",
  contactEmail: "contact_email",
  contactPhone: "contact_phone",
  notes: "notes",
} as const;

/**
 * Optimistic concurrency: the update applies only to the `version` the operator was looking at; otherwise 409
 * version_conflict (nothing is silently overwritten). Only fields that actually change are written and audited.
 */
export async function updateRestaurantProfile(
  deps: PlatformDeps,
  ctx: PlatformContext,
  tenantId: string,
  input: RestaurantProfileInput,
): Promise<{ version: number; changed: string[] }> {
  requirePlatformPermission(ctx, "restaurants.edit");
  const { db } = platformServices(deps);
  const now = serverNow(deps);
  return db.transaction().execute(async (tx) => {
    const current = await tx
      .selectFrom("tenants")
      .select([
        "id",
        "version",
        "status",
        "name",
        "legal_name",
        "contact_name",
        "contact_email",
        "contact_phone",
        "notes",
      ])
      .where("id", "=", tenantId)
      .forUpdate()
      .executeTakeFirst();
    if (!current) throw Errors.notFound("restaurant");
    if (current.version !== input.version)
      throw Errors.conflict("version_conflict", "The restaurant was changed by someone else", {
        currentVersion: current.version,
      });
    if (current.status === "closed")
      throw Errors.conflict("restaurant_closed", "Closed restaurants cannot be edited");

    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    const set: Record<string, string | null> = {};
    for (const [field, column] of Object.entries(PROFILE_COLUMNS) as [
      keyof typeof PROFILE_COLUMNS,
      (typeof PROFILE_COLUMNS)[keyof typeof PROFILE_COLUMNS],
    ][]) {
      const value = input[field];
      if (value === undefined) continue;
      const next = value === "" ? null : value;
      if (current[column] === next) continue;
      before[field] = current[column];
      after[field] = next;
      set[column] = next;
    }
    const changed = Object.keys(after);
    if (changed.length === 0) return { version: current.version, changed };
    if (set["name"] === null) throw Errors.validation({ name: "required" });
    const updated = await tx
      .updateTable("tenants")
      .set((eb) => ({ ...set, updated_at: now, version: eb("version", "+", 1) }))
      .where("id", "=", tenantId)
      .where("version", "=", input.version)
      .returning("version")
      .executeTakeFirstOrThrow();
    await recordPlatformAudit(tx, ctx, {
      action: "platform.restaurant.updated",
      targetType: "tenant",
      targetId: tenantId,
      tenantId,
      before,
      after,
    });
    return { version: updated.version, changed };
  });
}

// ---------------------------------------------------------------- owner access (restaurant-scoped)

export const AccountAccessInput = z.strictObject({ reason: text(3, 500) });

/**
 * Disables / re-enables one person's access to ONE restaurant: all their memberships at that restaurant's branches.
 * The global `users` row, their other restaurants, their history and their records are untouched. Only people who
 * are an owner of this restaurant are managed by FORRES (staff accounts belong to the restaurant). Disabling revokes
 * their staff sessions at this restaurant and drops their sockets. Idempotent: no change, no audit, `changed: false`.
 */
export async function setOwnerAccess(
  deps: PlatformDeps,
  ctx: PlatformContext,
  tenantId: string,
  userId: string,
  action: "disable" | "enable",
  input: z.infer<typeof AccountAccessInput>,
): Promise<{ changed: boolean; memberships: number; revokedSessions: number }> {
  requirePlatformPermission(ctx, "accounts.manage");
  requireRecentReauth(deps, ctx);
  const { db } = platformServices(deps);
  const now = serverNow(deps);
  const result = await db.transaction().execute(async (tx) => {
    const memberships = await tx
      .selectFrom("location_memberships")
      .select(["location_id", "role", "status"])
      .where("tenant_id", "=", tenantId)
      .where("user_id", "=", userId)
      .forUpdate()
      .execute();
    if (!memberships.some((m) => m.role === "owner")) throw Errors.notFound("owner account");
    const target = action === "disable" ? "disabled" : "active";
    const toChange = memberships.filter((m) => m.status !== target);
    if (toChange.length === 0)
      return { changed: false, memberships: memberships.length, revoked: [] as string[] };
    await tx
      .updateTable("location_memberships")
      .set(
        action === "disable"
          ? { status: "disabled", disabled_at: now, disabled_reason: input.reason }
          : { status: "active", disabled_at: null, disabled_reason: null },
      )
      .where("tenant_id", "=", tenantId)
      .where("user_id", "=", userId)
      .execute();
    const revoked =
      action === "disable"
        ? (
            await tx
              .updateTable("staff_sessions")
              .set({ revoked_at: now })
              .where("tenant_id", "=", tenantId)
              .where("user_id", "=", userId)
              .where("revoked_at", "is", null)
              .returning("id")
              .execute()
          ).map((s) => s.id)
        : [];
    await recordPlatformAudit(tx, ctx, {
      action: action === "disable" ? "platform.account.disabled" : "platform.account.enabled",
      targetType: "user",
      targetId: userId,
      tenantId,
      before: { status: toChange[0]?.status ?? null, memberships: toChange.length },
      after: { status: target, staffSessionsRevoked: revoked.length },
      reason: input.reason,
    });
    return { changed: true, memberships: memberships.length, revoked };
  });
  for (const id of result.revoked) deps.realtime?.disconnectStaffSession(id);
  return {
    changed: result.changed,
    memberships: result.memberships,
    revokedSessions: result.revoked.length,
  };
}

// ---------------------------------------------------------------- branch subscription suspension

export const SubscriptionStatusInput = z.strictObject({ reason: text(3, 500) });

/**
 * Suspends the CURRENT subscription of one branch. The existing entitlement policy then disables every gated feature
 * of THAT branch only (server-side, per request); the restaurant and its other branches are unaffected, staff can
 * still sign in (and see why features are unavailable), and no order, payment or receipt is touched.
 * Immediate effect; whether FORRES wants a grace period or end-of-day timing is open (Q10).
 */
export async function suspendSubscription(
  deps: PlatformDeps,
  ctx: PlatformContext,
  subscriptionId: string,
  input: z.infer<typeof SubscriptionStatusInput>,
): Promise<{ subscriptionId: string; status: "suspended" }> {
  requirePlatformPermission(ctx, "subscriptions.manage");
  requireRecentReauth(deps, ctx);
  const { db } = platformServices(deps);
  const now = serverNow(deps);
  return db.transaction().execute(async (tx) => {
    const sub = await tx
      .selectFrom("subscriptions")
      .select(["id", "tenant_id", "location_id", "status"])
      .where("id", "=", subscriptionId)
      .forUpdate()
      .executeTakeFirst();
    if (!sub) throw Errors.notFound("subscription");
    if (sub.status === "suspended")
      throw Errors.conflict("invalid_status", "The subscription is already suspended");
    if (sub.status !== "trial" && sub.status !== "active" && sub.status !== "past_due")
      throw Errors.conflict(
        "invalid_status",
        `Only a current subscription can be suspended (is ${sub.status})`,
      );
    await tx
      .updateTable("subscriptions")
      .set({
        status: "suspended",
        suspended_at: now,
        suspended_reason: input.reason,
        status_before_suspension: sub.status,
      })
      .where("id", "=", sub.id)
      .execute();
    await recordPlatformAudit(tx, ctx, {
      action: "platform.subscription.suspended",
      targetType: "subscription",
      targetId: sub.id,
      tenantId: sub.tenant_id,
      locationId: sub.location_id,
      before: { status: sub.status },
      after: { status: "suspended" },
      reason: input.reason,
    });
    return { subscriptionId: sub.id, status: "suspended" as const };
  });
}

export async function reactivateSubscription(
  deps: PlatformDeps,
  ctx: PlatformContext,
  subscriptionId: string,
  input: z.infer<typeof SubscriptionStatusInput>,
): Promise<{ subscriptionId: string; status: string }> {
  requirePlatformPermission(ctx, "subscriptions.manage");
  requireRecentReauth(deps, ctx);
  const { db } = platformServices(deps);
  return db.transaction().execute(async (tx) => {
    const sub = await tx
      .selectFrom("subscriptions")
      .select(["id", "tenant_id", "location_id", "status", "status_before_suspension"])
      .where("id", "=", subscriptionId)
      .forUpdate()
      .executeTakeFirst();
    if (!sub) throw Errors.notFound("subscription");
    if (sub.status !== "suspended")
      throw Errors.conflict("invalid_status", "The subscription is not suspended");
    // Restore exactly what was suspended (a trial stays a trial). Legacy rows without a record become 'active'.
    const restored = sub.status_before_suspension ?? "active";
    await tx
      .updateTable("subscriptions")
      .set({
        status: restored,
        suspended_at: null,
        suspended_reason: null,
        status_before_suspension: null,
      })
      .where("id", "=", sub.id)
      .execute();
    await recordPlatformAudit(tx, ctx, {
      action: "platform.subscription.reactivated",
      targetType: "subscription",
      targetId: sub.id,
      tenantId: sub.tenant_id,
      locationId: sub.location_id,
      before: { status: "suspended" },
      after: { status: restored },
      reason: input.reason,
    });
    return { subscriptionId: sub.id, status: restored };
  });
}
