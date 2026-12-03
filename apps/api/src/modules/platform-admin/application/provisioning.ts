/**
 * Restaurant provisioning (audit B-02): the ONLY production path that creates restaurants, branches and
 * subscriptions. Used by the platform API and the provisioning CLI alike.
 *
 * One transaction on the restricted platform role creates:
 *   tenant -> first branch -> default tax rates (10% standard, 8% reduced: pending tax sign-off, as in the audit)
 *   -> default All-Day menu (same shape as the menu-scheduling migration) -> subscription on an approved plan
 *   -> pending owner invitation -> platform audit events (one per entity).
 * Any failure rolls everything back. An Idempotency-Key (per operator) makes retries return the same restaurant.
 *
 * Plans: only the catalogue shipped by migration 2026120101 (Basic, Standard). No Premium, nothing invented.
 * Subscriptions stay per branch (existing model).
 */
import { z } from "zod";
import { serverNow } from "../../../app/deps.js";
import { PLAN_CATALOGUE } from "../../../infrastructure/database/migrations/2026120101_plan_catalogue.js";
import { AppError, Errors } from "../../../shared/errors/app-error.js";
import type { PlatformContext } from "../../../shared/types/access-context.js";
import { type PlatformTx, recordPlatformAudit } from "./audit.js";
import { platformServices, requireRecentReauth, type PlatformDeps } from "./auth.js";
import { requirePlatformPermission } from "./guards.js";
import { platformIdempotent } from "./idempotency.js";
import { type IssuedInvitation, createInvitation, publicInvitation } from "./invitations.js";

/** Plans that may be assigned: exactly the approved catalogue (legacy dev-only rows such as "premium" are excluded). */
export const PROVISIONABLE_PLAN_CODES: readonly string[] = PLAN_CATALOGUE.map((p) => p.code);

function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const phone = z
  .string()
  .trim()
  .regex(/^[0-9+() -]{6,30}$/, "digits, spaces, + ( ) -");
const isoDate = z.iso.datetime({ offset: true });

export const BranchInput = z.strictObject({
  name: text(1, 120),
  address: text(1, 300).nullish(),
  phone: phone.nullish(),
  timeZone: z.string().refine(isTimeZone, "unknown IANA time zone").default("Asia/Tokyo"),
});

export const SubscriptionInput = z
  .strictObject({
    planCode: z.string().refine((c) => PROVISIONABLE_PLAN_CODES.includes(c), {
      message: `one of ${PROVISIONABLE_PLAN_CODES.join(", ")}`,
    }),
    status: z.enum(["active", "trial"]).default("active"),
    startsAt: isoDate.optional(),
    endsAt: isoDate.nullish(),
    note: text(1, 500).nullish(),
  })
  .refine((s) => !s.endsAt || !s.startsAt || new Date(s.endsAt) > new Date(s.startsAt), {
    message: "endsAt must be after startsAt",
    path: ["endsAt"],
  });

export const OwnerInput = z.strictObject({
  email: z.email().max(254),
  displayName: text(1, 80).nullish(),
});

export const ProvisionRestaurantInput = z.strictObject({
  restaurant: z.strictObject({
    /** Display name (shown to staff and on receipts). */
    name: text(1, 120),
    /** Registered business / company name (optional until FORRES confirms required fields). */
    legalName: text(1, 200).nullish(),
    contactName: text(1, 80).nullish(),
    contactEmail: z.email().max(254).nullish(),
    contactPhone: phone.nullish(),
    notes: z.string().trim().max(2000).nullish(),
  }),
  branch: BranchInput,
  subscription: SubscriptionInput,
  owner: OwnerInput,
  /** Brand of the new restaurant. Optional when the platform has exactly one brand. */
  brandId: z.uuid().optional(),
});
export type ProvisionRestaurantInput = z.infer<typeof ProvisionRestaurantInput>;

export const AddBranchInput = z.strictObject({
  branch: BranchInput,
  subscription: SubscriptionInput,
  owner: OwnerInput.nullish(),
});
export type AddBranchInput = z.infer<typeof AddBranchInput>;

export interface ProvisionResult {
  tenantId: string;
  locationId: string;
  subscriptionId: string;
  planCode: string;
  invitation: IssuedInvitation;
}

/** Test-only fault injection: throws after the named step to prove the transaction leaves nothing behind. */
export type FaultHook = (step: string) => void;

async function resolveBrand(tx: PlatformTx, brandId: string | undefined): Promise<string> {
  if (brandId) {
    const b = await tx
      .selectFrom("brands")
      .select("id")
      .where("id", "=", brandId)
      .executeTakeFirst();
    if (!b) throw Errors.unprocessable("brand_not_found", "Unknown brand");
    return b.id;
  }
  const brands = await tx.selectFrom("brands").select("id").limit(2).execute();
  if (brands.length === 1 && brands[0]) return brands[0].id;
  throw brands.length === 0
    ? Errors.unprocessable(
        "platform_brand_missing",
        "No platform brand exists yet: create it with the bootstrap CLI (brand:create)",
      )
    : Errors.unprocessable("brand_required", "Several brands exist: specify brandId");
}

async function currentPlanVersion(tx: PlatformTx, planCode: string): Promise<string> {
  if (!PROVISIONABLE_PLAN_CODES.includes(planCode))
    throw Errors.unprocessable("plan_unavailable", "This plan cannot be assigned");
  const pv = await tx
    .selectFrom("plan_versions as v")
    .innerJoin("plans as p", "p.id", "v.plan_id")
    .select("v.id")
    .where("p.code", "=", planCode)
    .orderBy("v.version", "desc")
    .limit(1)
    .executeTakeFirst();
  if (!pv) throw Errors.unprocessable("plan_unavailable", "Plan is not in the catalogue");
  return pv.id;
}

/** Creates one branch with everything a working store needs. Runs inside the provisioning transaction. */
async function createBranchRows(
  tx: PlatformTx,
  ctx: PlatformContext,
  now: Date,
  tenantId: string,
  input: { branch: z.infer<typeof BranchInput>; subscription: z.infer<typeof SubscriptionInput> },
  fault: FaultHook,
): Promise<{ locationId: string; subscriptionId: string }> {
  const location = await tx
    .insertInto("locations")
    .values({
      tenant_id: tenantId,
      name: input.branch.name,
      time_zone: input.branch.timeZone,
      address: input.branch.address ?? null,
      phone: input.branch.phone ?? null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  fault("location");
  // Default rates as used by every existing branch; the restaurant can add rates (POST /menu/tax-rates).
  await tx
    .insertInto("tax_rates")
    .values([
      { tenant_id: tenantId, location_id: location.id, code: "standard", rate_bp: 1000 },
      { tenant_id: tenantId, location_id: location.id, code: "reduced", rate_bp: 800 },
    ])
    .execute();
  fault("tax_rates");
  // Same default menu the menu-scheduling migration gives every branch (items are assigned as they are created).
  await tx
    .insertInto("menus")
    .values({
      tenant_id: tenantId,
      location_id: location.id,
      name_ja: "終日メニュー",
      name_en: "All-Day Menu",
      menu_type: "all_day",
      availability_mode: "operating_hours",
      display_order: 0,
    })
    .execute();
  fault("menu");
  const planVersionId = await currentPlanVersion(tx, input.subscription.planCode);
  const sub = await tx
    .insertInto("subscriptions")
    .values({
      tenant_id: tenantId,
      location_id: location.id,
      plan_version_id: planVersionId,
      status: input.subscription.status,
      starts_at: input.subscription.startsAt ? new Date(input.subscription.startsAt) : now,
      ends_at: input.subscription.endsAt ? new Date(input.subscription.endsAt) : null,
      created_by_operator_id: ctx.operatorId,
      note: input.subscription.note ?? null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  fault("subscription");
  await recordPlatformAudit(tx, ctx, {
    action: "platform.branch.created",
    targetType: "location",
    targetId: location.id,
    tenantId,
    locationId: location.id,
    after: {
      name: input.branch.name,
      timeZone: input.branch.timeZone,
      taxRates: { standard: 1000, reduced: 800 },
      defaultMenu: "all_day",
    },
  });
  await recordPlatformAudit(tx, ctx, {
    action: "platform.subscription.assigned",
    targetType: "subscription",
    targetId: sub.id,
    tenantId,
    locationId: location.id,
    after: {
      planCode: input.subscription.planCode,
      status: input.subscription.status,
      startsAt: input.subscription.startsAt ?? now.toISOString(),
      endsAt: input.subscription.endsAt ?? null,
    },
  });
  return { locationId: location.id, subscriptionId: sub.id };
}

async function inviteOwner(
  tx: PlatformTx,
  deps: PlatformDeps,
  ctx: PlatformContext,
  now: Date,
  ids: { tenantId: string; locationId: string },
  owner: z.infer<typeof OwnerInput>,
): Promise<IssuedInvitation> {
  const inv = await createInvitation(tx, deps.config, now, {
    ...ids,
    email: owner.email,
    role: "owner",
    displayName: owner.displayName ?? null,
    issuedBy: { kind: "platform", id: ctx.operatorId },
  });
  await recordPlatformAudit(tx, ctx, {
    action: "platform.invitation.issued",
    targetType: "user_invitation",
    targetId: inv.invitationId,
    ...ids,
    after: { email: inv.email, role: inv.role, expiresAt: inv.expiresAt },
  });
  return publicInvitation(inv);
}

/** Strips one-time secrets from a response before it is stored for idempotent replays. */
function storable(result: ProvisionResult): ProvisionResult {
  return { ...result, invitation: { ...result.invitation, activationUrl: null } };
}

export async function provisionRestaurant(
  deps: PlatformDeps,
  ctx: PlatformContext,
  input: ProvisionRestaurantInput,
  idempotencyKey: string,
  fault: FaultHook = () => undefined,
): Promise<{ status: number; body: ProvisionResult; replayed: boolean }> {
  requirePlatformPermission(ctx, "restaurants.create");
  const { db } = platformServices(deps);
  const now = serverNow(deps);
  return db.transaction().execute((tx) =>
    platformIdempotent(
      tx,
      {
        operatorId: ctx.operatorId,
        scope: "provision-restaurant",
        key: idempotencyKey,
        request: input,
      },
      async () => {
        const brandId = await resolveBrand(tx, input.brandId);
        const tenant = await tx
          .insertInto("tenants")
          .values({
            brand_id: brandId,
            name: input.restaurant.name,
            legal_name: input.restaurant.legalName ?? null,
            contact_name: input.restaurant.contactName ?? null,
            contact_email: input.restaurant.contactEmail ?? null,
            contact_phone: input.restaurant.contactPhone ?? null,
            notes: input.restaurant.notes ?? null,
            created_by_operator_id: ctx.operatorId,
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        fault("tenant");
        await recordPlatformAudit(tx, ctx, {
          action: "platform.restaurant.created",
          targetType: "tenant",
          targetId: tenant.id,
          tenantId: tenant.id,
          after: {
            name: input.restaurant.name,
            legalName: input.restaurant.legalName ?? null,
            contactName: input.restaurant.contactName ?? null,
            contactEmail: input.restaurant.contactEmail ?? null,
            brandId,
          },
        });
        const branch = await createBranchRows(tx, ctx, now, tenant.id, input, fault);
        const invitation = await inviteOwner(
          tx,
          deps,
          ctx,
          now,
          { tenantId: tenant.id, locationId: branch.locationId },
          input.owner,
        );
        fault("invitation");
        const result: ProvisionResult = {
          tenantId: tenant.id,
          locationId: branch.locationId,
          subscriptionId: branch.subscriptionId,
          planCode: input.subscription.planCode,
          invitation,
        };
        return { status: 201, stored: storable(result), returned: result };
      },
    ),
  );
}

export interface AddBranchResult {
  tenantId: string;
  locationId: string;
  subscriptionId: string;
  planCode: string;
  invitation: IssuedInvitation | null;
}

export async function addBranch(
  deps: PlatformDeps,
  ctx: PlatformContext,
  tenantId: string,
  input: AddBranchInput,
  idempotencyKey: string,
): Promise<{ status: number; body: AddBranchResult; replayed: boolean }> {
  requirePlatformPermission(ctx, "restaurants.create");
  const { db } = platformServices(deps);
  const now = serverNow(deps);
  return db.transaction().execute((tx) =>
    platformIdempotent(
      tx,
      {
        operatorId: ctx.operatorId,
        scope: `add-branch:${tenantId}`,
        key: idempotencyKey,
        request: input,
      },
      async () => {
        const tenant = await tx
          .selectFrom("tenants")
          .select(["id", "status"])
          .where("id", "=", tenantId)
          .forUpdate()
          .executeTakeFirst();
        if (!tenant) throw Errors.notFound("restaurant");
        if (tenant.status !== "active")
          throw new AppError(409, "tenant_inactive", "The restaurant is not active");
        const branch = await createBranchRows(tx, ctx, now, tenantId, input, () => undefined);
        const invitation = input.owner
          ? await inviteOwner(
              tx,
              deps,
              ctx,
              now,
              { tenantId, locationId: branch.locationId },
              input.owner,
            )
          : null;
        const result: AddBranchResult = {
          tenantId,
          ...branch,
          planCode: input.subscription.planCode,
          invitation,
        };
        return {
          status: 201,
          stored: {
            ...result,
            invitation: invitation ? { ...invitation, activationUrl: null } : null,
          },
          returned: result,
        };
      },
    ),
  );
}

export const ChangeSubscriptionInput = SubscriptionInput;
export type ChangeSubscriptionInput = z.infer<typeof SubscriptionInput>;

/**
 * Assign or change a branch's plan (history = rows): the current subscription is ended ('cancelled', ends now) and a
 * new one starts. Requires step-up re-authentication. Existing data is untouched.
 */
export async function changeSubscription(
  deps: PlatformDeps,
  ctx: PlatformContext,
  locationId: string,
  input: ChangeSubscriptionInput,
): Promise<{ subscriptionId: string; planCode: string }> {
  requirePlatformPermission(ctx, "subscriptions.manage");
  requireRecentReauth(deps, ctx);
  const { db } = platformServices(deps);
  const now = serverNow(deps);
  return db.transaction().execute(async (tx) => {
    const location = await tx
      .selectFrom("locations")
      .select(["id", "tenant_id"])
      .where("id", "=", locationId)
      .executeTakeFirst();
    if (!location) throw Errors.notFound("branch");
    const current = await tx
      .selectFrom("subscriptions as s")
      .innerJoin("plan_versions as v", "v.id", "s.plan_version_id")
      .innerJoin("plans as p", "p.id", "v.plan_id")
      .select(["s.id", "s.status", "s.starts_at", "s.ends_at", "p.code"])
      .where("s.location_id", "=", locationId)
      .where("s.status", "in", ["trial", "active", "past_due", "suspended"])
      .forUpdate("s")
      .executeTakeFirst();
    if (current)
      await tx
        .updateTable("subscriptions")
        .set({
          status: "cancelled",
          ends_at: current.ends_at && current.ends_at < now ? current.ends_at : now,
        })
        .where("id", "=", current.id)
        .execute();
    const planVersionId = await currentPlanVersion(tx, input.planCode);
    const sub = await tx
      .insertInto("subscriptions")
      .values({
        tenant_id: location.tenant_id,
        location_id: locationId,
        plan_version_id: planVersionId,
        status: input.status,
        starts_at: input.startsAt ? new Date(input.startsAt) : now,
        ends_at: input.endsAt ? new Date(input.endsAt) : null,
        created_by_operator_id: ctx.operatorId,
        note: input.note ?? null,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await recordPlatformAudit(tx, ctx, {
      action: "platform.subscription.changed",
      targetType: "subscription",
      targetId: sub.id,
      tenantId: location.tenant_id,
      locationId,
      before: current
        ? { subscriptionId: current.id, planCode: current.code, status: current.status }
        : null,
      after: {
        planCode: input.planCode,
        status: input.status,
        startsAt: input.startsAt ?? now.toISOString(),
        endsAt: input.endsAt ?? null,
      },
      reason: input.note ?? null,
    });
    return { subscriptionId: sub.id, planCode: input.planCode };
  });
}
