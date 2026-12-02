/**
 * Read models for operators (platform.view). Restaurant metadata only: no orders, payments, receipts or customer
 * contacts (the platform role has no privileges on those tables), and NEVER token hashes or links.
 */
import { serverNow } from "../../../app/deps.js";
import { Errors } from "../../../shared/errors/app-error.js";
import type { PlatformContext } from "../../../shared/types/access-context.js";
import { resolveEntitlements } from "../../entitlements/index.js";
import { platformServices, type PlatformDeps } from "./auth.js";
import { requirePlatformPermission } from "./guards.js";
import { PROVISIONABLE_PLAN_CODES } from "./provisioning.js";

export async function listPlans(deps: PlatformDeps, ctx: PlatformContext) {
  requirePlatformPermission(ctx, "platform.view");
  const { db } = platformServices(deps);
  const rows = await db
    .selectFrom("plans as p")
    .innerJoin("plan_versions as v", "v.plan_id", "p.id")
    .leftJoin("plan_version_features as f", "f.plan_version_id", "v.id")
    .select(["p.code", "p.name", "v.version", "f.feature_key"])
    .where("p.code", "in", [...PROVISIONABLE_PLAN_CODES])
    .orderBy("p.code")
    .orderBy("v.version", "desc")
    .execute();
  const plans = new Map<
    string,
    { code: string; name: string; version: number; features: string[] }
  >();
  for (const r of rows) {
    const p = plans.get(r.code) ?? { code: r.code, name: r.name, version: r.version, features: [] };
    if (r.version === p.version && r.feature_key) p.features.push(r.feature_key);
    plans.set(r.code, p);
  }
  return [...plans.values()];
}

export async function listRestaurants(
  deps: PlatformDeps,
  ctx: PlatformContext,
  filter: { q?: string | undefined; status?: string | undefined },
) {
  requirePlatformPermission(ctx, "platform.view");
  const { db } = platformServices(deps);
  let q = db
    .selectFrom("tenants as t")
    .select(["t.id", "t.name", "t.legal_name", "t.status", "t.created_at"])
    .orderBy("t.created_at", "desc")
    .limit(200);
  if (filter.status) q = q.where("t.status", "=", filter.status as "active");
  if (filter.q) {
    const like = `%${filter.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    q = q.where((eb) => eb.or([eb("t.name", "ilike", like), eb("t.legal_name", "ilike", like)]));
  }
  const tenants = await q.execute();
  const ids = tenants.map((t) => t.id);
  const branches = ids.length
    ? await db
        .selectFrom("locations as l")
        .leftJoin("subscriptions as s", (j) =>
          j
            .onRef("s.location_id", "=", "l.id")
            .on("s.status", "in", ["trial", "active", "past_due", "suspended"]),
        )
        .leftJoin("plan_versions as v", "v.id", "s.plan_version_id")
        .leftJoin("plans as p", "p.id", "v.plan_id")
        .select([
          "l.id",
          "l.tenant_id",
          "l.name",
          "p.code as plan",
          "s.status as subscriptionStatus",
        ])
        .where("l.tenant_id", "in", ids)
        .orderBy("l.created_at")
        .execute()
    : [];
  return tenants.map((t) => ({
    id: t.id,
    name: t.name,
    legalName: t.legal_name,
    status: t.status,
    createdAt: t.created_at,
    branches: branches
      .filter((b) => b.tenant_id === t.id)
      .map((b) => ({
        id: b.id,
        name: b.name,
        plan: b.plan,
        subscriptionStatus: b.subscriptionStatus,
      })),
  }));
}

export async function getRestaurant(deps: PlatformDeps, ctx: PlatformContext, tenantId: string) {
  requirePlatformPermission(ctx, "platform.view");
  const { db } = platformServices(deps);
  const now = serverNow(deps);
  const t = await db
    .selectFrom("tenants")
    .select([
      "id",
      "name",
      "legal_name",
      "contact_name",
      "contact_email",
      "contact_phone",
      "notes",
      "status",
      "suspended_at",
      "suspended_reason",
      "created_at",
      "version",
    ])
    .where("id", "=", tenantId)
    .executeTakeFirst();
  if (!t) throw Errors.notFound("restaurant");
  const [locations, members, invitations, subscriptions] = await Promise.all([
    db
      .selectFrom("locations")
      .select(["id", "name", "time_zone", "address", "phone", "created_at"])
      .where("tenant_id", "=", tenantId)
      .orderBy("created_at")
      .execute(),
    db
      .selectFrom("location_memberships as m")
      .innerJoin("users as u", "u.id", "m.user_id")
      .select(["m.location_id", "m.role", "u.id", "u.email", "u.display_name", "u.status"])
      .where("m.tenant_id", "=", tenantId)
      .where("m.role", "=", "owner")
      .execute(),
    db
      .selectFrom("user_invitations")
      .select([
        "id",
        "location_id",
        "email",
        "role",
        "expires_at",
        "accepted_at",
        "revoked_at",
        "created_at",
      ])
      .where("tenant_id", "=", tenantId)
      .orderBy("created_at", "desc")
      .limit(100)
      .execute(),
    db
      .selectFrom("subscriptions as s")
      .innerJoin("plan_versions as v", "v.id", "s.plan_version_id")
      .innerJoin("plans as p", "p.id", "v.plan_id")
      .select([
        "s.id",
        "s.location_id",
        "s.status",
        "s.starts_at",
        "s.ends_at",
        "s.created_at",
        "p.code",
      ])
      .where("s.tenant_id", "=", tenantId)
      .orderBy("s.created_at", "desc")
      .execute(),
  ]);
  const entitlements = await db
    .transaction()
    .execute((tx) => Promise.all(locations.map((l) => resolveEntitlements(tx, l.id))));
  const branches = locations.map((l, i) => {
    const ent = entitlements[i] ?? { features: new Set<string>(), planCode: null, status: null };
    return {
      id: l.id,
      name: l.name,
      timeZone: l.time_zone,
      address: l.address,
      phone: l.phone,
      createdAt: l.created_at,
      effectiveFeatures: [...ent.features].sort(),
      currentPlan: ent.planCode,
      subscriptionStatus: ent.status,
      subscriptions: subscriptions
        .filter((s) => s.location_id === l.id)
        .map((s) => ({
          id: s.id,
          planCode: s.code,
          status: s.status,
          startsAt: s.starts_at,
          endsAt: s.ends_at,
          createdAt: s.created_at,
        })),
    };
  });
  return {
    id: t.id,
    name: t.name,
    legalName: t.legal_name,
    contact: { name: t.contact_name, email: t.contact_email, phone: t.contact_phone },
    notes: t.notes,
    status: t.status,
    suspendedAt: t.suspended_at,
    suspendedReason: t.suspended_reason,
    createdAt: t.created_at,
    version: t.version,
    branches,
    owners: members.map((m) => ({
      userId: m.id,
      locationId: m.location_id,
      email: m.email,
      displayName: m.display_name,
      status: m.status,
    })),
    invitations: invitations.map((i) => ({
      id: i.id,
      locationId: i.location_id,
      email: i.email,
      role: i.role,
      status: i.accepted_at
        ? "accepted"
        : i.revoked_at
          ? "revoked"
          : i.expires_at <= now
            ? "expired"
            : "pending",
      expiresAt: i.expires_at,
      createdAt: i.created_at,
    })),
  };
}

export async function listPlatformAudit(
  deps: PlatformDeps,
  ctx: PlatformContext,
  filter: { tenantId?: string | undefined; limit?: number | undefined },
) {
  requirePlatformPermission(ctx, "platform.view");
  const { db } = platformServices(deps);
  let q = db
    .selectFrom("platform_audit_events")
    .select([
      "id",
      "actor_type",
      "operator_id",
      "action",
      "outcome",
      "target_type",
      "target_id",
      "tenant_id",
      "location_id",
      "before",
      "after",
      "reason",
      "request_id",
      "created_at",
    ])
    .orderBy("created_at", "desc")
    .limit(Math.min(filter.limit ?? 100, 500));
  if (filter.tenantId) q = q.where("tenant_id", "=", filter.tenantId);
  return q.execute();
}
