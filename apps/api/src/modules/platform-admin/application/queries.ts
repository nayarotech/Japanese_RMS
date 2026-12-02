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

/** White-label brands a new restaurant can be created under (read-only; brands are created by the bootstrap CLI). */
export async function listBrands(deps: PlatformDeps, ctx: PlatformContext) {
  requirePlatformPermission(ctx, "platform.view");
  const { db } = platformServices(deps);
  const rows = await db
    .selectFrom("brands")
    .select(["id", "display_name", "short_mark", "created_at"])
    .orderBy("created_at")
    .limit(100)
    .execute();
  return rows.map((b) => ({ id: b.id, displayName: b.display_name, shortMark: b.short_mark }));
}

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

/** "Current" subscription = the one row per branch the unique index allows (it may be suspended or past its end). */
const CURRENT_STATUSES = ["trial", "active", "past_due", "suspended"] as const;

export const RESTAURANT_SORTS = ["created_desc", "created_asc", "name_asc", "name_desc"] as const;
export interface RestaurantListFilter {
  q?: string | undefined;
  status?: "active" | "suspended" | "closed" | undefined;
  plan?: string | undefined;
  sort?: (typeof RESTAURANT_SORTS)[number] | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const likePattern = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * Server-side search, filters, sorting and pagination (page size ≤ 100). Search covers restaurant name, legal name,
 * exact restaurant id, and owner / invited-owner email (needed to find "the restaurant of owner X").
 */
export async function listRestaurants(
  deps: PlatformDeps,
  ctx: PlatformContext,
  filter: RestaurantListFilter,
) {
  requirePlatformPermission(ctx, "platform.view");
  const { db } = platformServices(deps);
  const pageSize = Math.min(Math.max(filter.pageSize ?? 25, 1), 100);
  const page = Math.max(filter.page ?? 1, 1);
  let base = db.selectFrom("tenants as t");
  if (filter.status) base = base.where("t.status", "=", filter.status);
  if (filter.plan) {
    const plan = filter.plan;
    base = base.where((eb) =>
      eb.exists(
        eb
          .selectFrom("subscriptions as s")
          .innerJoin("plan_versions as v", "v.id", "s.plan_version_id")
          .innerJoin("plans as p", "p.id", "v.plan_id")
          .select("s.id")
          .whereRef("s.tenant_id", "=", "t.id")
          .where("s.status", "in", [...CURRENT_STATUSES])
          .where("p.code", "=", plan),
      ),
    );
  }
  const q = filter.q?.trim();
  if (q) {
    const like = likePattern(q);
    base = base.where((eb) =>
      eb.or([
        eb("t.name", "ilike", like),
        eb("t.legal_name", "ilike", like),
        ...(UUID_RE.test(q) ? [eb("t.id", "=", q)] : []),
        eb.exists(
          eb
            .selectFrom("location_memberships as m")
            .innerJoin("users as u", "u.id", "m.user_id")
            .select("m.user_id")
            .whereRef("m.tenant_id", "=", "t.id")
            .where("m.role", "=", "owner")
            .where("u.email", "ilike", like),
        ),
        eb.exists(
          eb
            .selectFrom("user_invitations as i")
            .select("i.id")
            .whereRef("i.tenant_id", "=", "t.id")
            .where("i.email", "ilike", like),
        ),
      ]),
    );
  }
  const total = await base
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .executeTakeFirstOrThrow();
  const sort = filter.sort ?? "created_desc";
  let rowsQ = base
    .select(["t.id", "t.name", "t.legal_name", "t.status", "t.created_at"])
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  rowsQ =
    sort === "created_asc"
      ? rowsQ.orderBy("t.created_at", "asc").orderBy("t.id")
      : sort === "name_asc"
        ? rowsQ.orderBy("t.name", "asc").orderBy("t.id")
        : sort === "name_desc"
          ? rowsQ.orderBy("t.name", "desc").orderBy("t.id")
          : rowsQ.orderBy("t.created_at", "desc").orderBy("t.id");
  const tenants = await rowsQ.execute();
  const ids = tenants.map((t) => t.id);
  const now = serverNow(deps);
  const [branches, owners, invitations] = ids.length
    ? await Promise.all([
        db
          .selectFrom("locations as l")
          .leftJoin("subscriptions as s", (j) =>
            j.onRef("s.location_id", "=", "l.id").on("s.status", "in", [...CURRENT_STATUSES]),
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
          .execute(),
        db
          .selectFrom("location_memberships")
          .select(["tenant_id", "user_id", "status"])
          .where("tenant_id", "in", ids)
          .where("role", "=", "owner")
          .execute(),
        db
          .selectFrom("user_invitations")
          .select(["tenant_id"])
          .where("tenant_id", "in", ids)
          .where("accepted_at", "is", null)
          .where("revoked_at", "is", null)
          .where("expires_at", ">", now)
          .execute(),
      ])
    : [[], [], []];
  return {
    restaurants: tenants.map((t) => {
      const own = owners.filter((o) => o.tenant_id === t.id);
      return {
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
        owners: {
          active: new Set(own.filter((o) => o.status === "active").map((o) => o.user_id)).size,
          disabled: new Set(own.filter((o) => o.status === "disabled").map((o) => o.user_id)).size,
        },
        pendingInvitations: invitations.filter((i) => i.tenant_id === t.id).length,
      };
    }),
    total: Number(total.n),
    page,
    pageSize,
  };
}

/**
 * Dashboard aggregates. Every number is a COUNT over existing rows; no revenue, growth or transaction data exists
 * on the platform side (the platform role cannot read orders or payments). Definitions are part of the response
 * contract and documented in phase-2b-admin-ui.md.
 */
export async function getDashboard(deps: PlatformDeps, ctx: PlatformContext) {
  requirePlatformPermission(ctx, "platform.view");
  const { db } = platformServices(deps);
  const now = serverNow(deps);
  const in30 = new Date(now.getTime() + 30 * 86_400_000);
  const [tenants, branches, subs, invitations, recent] = await Promise.all([
    db
      .selectFrom("tenants")
      .select(["status", (eb) => eb.fn.countAll<string>().as("n")])
      .groupBy("status")
      .execute(),
    db
      .selectFrom("locations")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("subscriptions as s")
      .innerJoin("plan_versions as v", "v.id", "s.plan_version_id")
      .innerJoin("plans as p", "p.id", "v.plan_id")
      .select(({ fn, eb }) => [
        "p.code",
        "s.status",
        fn.countAll<string>().as("n"),
        fn
          .count<string>("s.id")
          .filterWhere(eb.and([eb("s.ends_at", ">", now), eb("s.ends_at", "<=", in30)]))
          .as("ending_soon"),
        fn.count<string>("s.id").filterWhere("s.ends_at", "<=", now).as("ended"),
      ])
      .where("s.status", "in", [...CURRENT_STATUSES])
      .groupBy(["p.code", "s.status"])
      .execute(),
    db
      .selectFrom("user_invitations")
      .select(({ fn, eb }) => [
        fn.count<string>("id").filterWhere("expires_at", ">", now).as("pending"),
        fn
          .count<string>("id")
          .filterWhere(eb("expires_at", "<=", now))
          .as("expired"),
      ])
      .where("accepted_at", "is", null)
      .where("revoked_at", "is", null)
      .executeTakeFirstOrThrow(),
    listPlatformAudit(deps, ctx, { pageSize: 10 }),
  ]);
  const byStatus = (s: string) => Number(tenants.find((t) => t.status === s)?.n ?? 0);
  const sum = (rows: typeof subs, pick: (r: (typeof subs)[number]) => string | number) =>
    rows.reduce((acc, r) => acc + Number(pick(r)), 0);
  const branchTotal = Number(branches.n);
  const withSubscription = sum(subs, (r) => r.n);
  return {
    restaurants: {
      total: byStatus("active") + byStatus("suspended") + byStatus("closed"),
      active: byStatus("active"),
      suspended: byStatus("suspended"),
      closed: byStatus("closed"),
    },
    branches: {
      total: branchTotal,
      byPlan: Object.fromEntries(
        PROVISIONABLE_PLAN_CODES.map((code) => [
          code,
          sum(
            subs.filter((r) => r.code === code),
            (r) => r.n,
          ),
        ]),
      ) as Record<string, number>,
      otherPlans: sum(
        subs.filter((r) => !PROVISIONABLE_PLAN_CODES.includes(r.code)),
        (r) => r.n,
      ),
      withoutSubscription: branchTotal - withSubscription,
      trial: sum(
        subs.filter((r) => r.status === "trial"),
        (r) => r.n,
      ),
      subscriptionSuspended: sum(
        subs.filter((r) => r.status === "suspended"),
        (r) => r.n,
      ),
      endingWithin30Days: sum(subs, (r) => r.ending_soon),
      endedNotRenewed: sum(subs, (r) => r.ended),
    },
    invitations: { pending: Number(invitations.pending), expired: Number(invitations.expired) },
    recentActivity: recent.events,
    generatedAt: now,
  };
}

export const INVITATION_STATUSES = ["pending", "expired", "accepted", "revoked"] as const;

/** Owner invitations across restaurants (no tokens, ever), with server-side status filter, search and pagination. */
export async function listInvitations(
  deps: PlatformDeps,
  ctx: PlatformContext,
  filter: {
    status?: (typeof INVITATION_STATUSES)[number] | undefined;
    q?: string | undefined;
    page?: number | undefined;
    pageSize?: number | undefined;
  },
) {
  requirePlatformPermission(ctx, "platform.view");
  const { db } = platformServices(deps);
  const now = serverNow(deps);
  const pageSize = Math.min(Math.max(filter.pageSize ?? 25, 1), 100);
  const page = Math.max(filter.page ?? 1, 1);
  let base = db
    .selectFrom("user_invitations as i")
    .innerJoin("tenants as t", "t.id", "i.tenant_id")
    .innerJoin("locations as l", "l.id", "i.location_id");
  if (filter.status === "pending")
    base = base
      .where("i.accepted_at", "is", null)
      .where("i.revoked_at", "is", null)
      .where("i.expires_at", ">", now);
  if (filter.status === "expired")
    base = base
      .where("i.accepted_at", "is", null)
      .where("i.revoked_at", "is", null)
      .where("i.expires_at", "<=", now);
  if (filter.status === "accepted") base = base.where("i.accepted_at", "is not", null);
  if (filter.status === "revoked") base = base.where("i.revoked_at", "is not", null);
  const q = filter.q?.trim();
  if (q) {
    const like = likePattern(q);
    base = base.where((eb) => eb.or([eb("i.email", "ilike", like), eb("t.name", "ilike", like)]));
  }
  const total = await base
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .executeTakeFirstOrThrow();
  const rows = await base
    .select([
      "i.id",
      "i.tenant_id",
      "i.location_id",
      "i.email",
      "i.role",
      "i.expires_at",
      "i.accepted_at",
      "i.revoked_at",
      "i.created_at",
      "t.name as restaurant_name",
      "l.name as branch_name",
    ])
    .orderBy("i.created_at", "desc")
    .orderBy("i.id")
    .limit(pageSize)
    .offset((page - 1) * pageSize)
    .execute();
  return {
    invitations: rows.map((i) => ({
      id: i.id,
      tenantId: i.tenant_id,
      locationId: i.location_id,
      restaurantName: i.restaurant_name,
      branchName: i.branch_name,
      email: i.email,
      role: i.role,
      status: invitationStatus(i, now),
      expiresAt: i.expires_at,
      acceptedAt: i.accepted_at,
      createdAt: i.created_at,
    })),
    total: Number(total.n),
    page,
    pageSize,
  };
}

function invitationStatus(
  i: { accepted_at: Date | null; revoked_at: Date | null; expires_at: Date },
  now: Date,
): (typeof INVITATION_STATUSES)[number] {
  return i.accepted_at
    ? "accepted"
    : i.revoked_at
      ? "revoked"
      : i.expires_at <= now
        ? "expired"
        : "pending";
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
      .select([
        "m.location_id",
        "m.role",
        "m.status as membership_status",
        "m.disabled_reason",
        "u.id",
        "u.email",
        "u.display_name",
        "u.status",
      ])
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
        "s.note",
        "s.suspended_at",
        "s.suspended_reason",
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
          note: s.note,
          suspendedAt: s.suspended_at,
          suspendedReason: s.suspended_reason,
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
    /** One row per owner membership (branch). `accessStatus` is this restaurant only; `userStatus` is global. */
    owners: members.map((m) => ({
      userId: m.id,
      locationId: m.location_id,
      email: m.email,
      displayName: m.display_name,
      status: m.status,
      userStatus: m.status,
      accessStatus: m.membership_status,
      disabledReason: m.disabled_reason,
    })),
    invitations: invitations.map((i) => ({
      id: i.id,
      locationId: i.location_id,
      email: i.email,
      role: i.role,
      status: invitationStatus(i, now),
      expiresAt: i.expires_at,
      createdAt: i.created_at,
    })),
  };
}

export interface AuditFilter {
  tenantId?: string | undefined;
  /** Operator email (substring). */
  operator?: string | undefined;
  /** Action prefix, e.g. "platform.restaurant". */
  action?: string | undefined;
  outcome?: "success" | "denied" | "failure" | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
}

/**
 * Append-only platform audit, newest first, with grounded filters. Page size ≤ 100; `hasMore` instead of a total
 * count (the log only grows). IP addresses and user agents are not returned to the UI.
 */
export async function listPlatformAudit(
  deps: PlatformDeps,
  ctx: PlatformContext,
  filter: AuditFilter,
) {
  requirePlatformPermission(ctx, "platform.view");
  const { db } = platformServices(deps);
  const pageSize = Math.min(Math.max(filter.pageSize ?? 50, 1), 100);
  const page = Math.max(filter.page ?? 1, 1);
  let q = db
    .selectFrom("platform_audit_events as e")
    .leftJoin("platform_operators as o", "o.id", "e.operator_id")
    .leftJoin("tenants as t", "t.id", "e.tenant_id")
    .select([
      "e.id",
      "e.actor_type",
      "e.actor_label",
      "e.operator_id",
      "o.email as operator_email",
      "o.display_name as operator_name",
      "e.action",
      "e.outcome",
      "e.target_type",
      "e.target_id",
      "e.tenant_id",
      "t.name as tenant_name",
      "e.location_id",
      "e.before",
      "e.after",
      "e.reason",
      "e.request_id",
      "e.created_at",
    ])
    .orderBy("e.created_at", "desc")
    .orderBy("e.id", "desc")
    .limit(pageSize + 1)
    .offset((page - 1) * pageSize);
  if (filter.tenantId) q = q.where("e.tenant_id", "=", filter.tenantId);
  if (filter.operator) q = q.where("o.email", "ilike", likePattern(filter.operator.trim()));
  if (filter.action)
    q = q.where("e.action", "like", `${filter.action.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  if (filter.outcome) q = q.where("e.outcome", "=", filter.outcome);
  if (filter.from) q = q.where("e.created_at", ">=", filter.from);
  if (filter.to) q = q.where("e.created_at", "<", filter.to);
  const rows = await q.execute();
  return {
    events: rows.slice(0, pageSize).map((e) => ({
      id: e.id,
      createdAt: e.created_at,
      actorType: e.actor_type,
      actorLabel: e.actor_label,
      operator: e.operator_id
        ? { id: e.operator_id, email: e.operator_email, displayName: e.operator_name }
        : null,
      action: e.action,
      outcome: e.outcome,
      target: e.target_type ? { type: e.target_type, id: e.target_id } : null,
      tenant: e.tenant_id ? { id: e.tenant_id, name: e.tenant_name } : null,
      locationId: e.location_id,
      before: e.before,
      after: e.after,
      reason: e.reason,
      requestId: e.request_id,
    })),
    page,
    pageSize,
    hasMore: rows.length > pageSize,
  };
}
