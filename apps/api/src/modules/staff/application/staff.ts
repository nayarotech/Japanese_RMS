/**
 * Restaurant staff management (Phase 2C, audit B-05): owners manage their own employees without FORRES.
 *
 * Identity model (unchanged): `users` is a GLOBAL identity (one email = one person, possibly at several restaurants);
 * access is a `location_memberships` row per branch with its own role and status. Everything here acts on
 * MEMBERSHIPS of the caller's restaurant, never on the global account, so another restaurant of the same person is
 * never affected.
 *
 * Authorization rules (server-side; the UI only mirrors them):
 * - The caller needs `staff.manage` (owner only; managers do not have it until FORRES approves a policy).
 * - Branch scope: the caller manages only branches where THEY hold an active membership that grants `staff.manage`.
 *   Holding it at branch A gives nothing at branch B. Anything outside that scope is reported as not found.
 * - Owner accounts belong to FORRES (contract holders; invited, reset and disabled from the FORRES console). Staff
 *   management never changes, disables, resets or creates an owner membership, so the last active owner can never
 *   be removed through it.
 * - Nobody changes, disables or resets THEMSELVES.
 * - A role can only be handed out if the caller holds every permission of that role (no privilege escalation).
 * - Password resets change the GLOBAL password: allowed only for people who work at this restaurant only, at
 *   branches the caller manages. Anyone with a membership at another restaurant is refused (FORRES/self-service).
 *
 * Effects on sessions: disabling a membership revokes that person's sessions AT THAT BRANCH and drops their sockets;
 * a role change drops their sockets at that branch (HTTP already re-reads the role on every request), so the
 * reconnecting socket joins the rooms of the NEW role. Nothing is deleted: orders, payments, receipts and audit keep
 * their actor ids. Every change is audited in the restaurant audit trail, in the same transaction.
 */
import { sql } from "kysely";
import { z } from "zod";
import type { AppDeps } from "../../../app/deps.js";
import { serverNow } from "../../../app/deps.js";
import { type Tx, withTenantTransaction } from "../../../infrastructure/database/db.js";
import type { StaffRole } from "../../../infrastructure/database/schema.js";
import { AppError, Errors } from "../../../shared/errors/app-error.js";
import type { StaffContext } from "../../../shared/types/access-context.js";
import { recordAudit } from "../../audit/index.js";
import { coversRole, permissionsFor, requirePermission } from "../../authorization/index.js";
import {
  type IssuedInvitation,
  createInvitation,
  createPasswordResetLink,
  publicInvitation,
} from "../../identity/application/links.js";

const UNIQUE_VIOLATION = "23505";

/** Roles a restaurant may assign itself. `owner` is managed by FORRES only. */
export const MANAGEABLE_ROLES = ["manager", "cashier", "waiter", "kitchen"] as const;
export type ManageableRole = (typeof MANAGEABLE_ROLES)[number];

export const STAFF_DENIAL_CODES = new Set([
  "staff_self_change",
  "staff_owner_protected",
  "staff_role_not_allowed",
  "staff_reset_not_allowed",
]);

const selfChange = () =>
  new AppError(403, "staff_self_change", "You cannot change your own access");
const ownerProtected = () =>
  new AppError(
    403,
    "staff_owner_protected",
    "Owner accounts are managed by FORRES, not through staff management",
  );
const roleNotAllowed = () =>
  new AppError(403, "staff_role_not_allowed", "You cannot assign this role");

// ---------------------------------------------------------------- inputs

const reason = z.string().trim().min(3).max(500);
const Role = z.enum(MANAGEABLE_ROLES);
const PageQuery = {
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
};

export const MemberListQuery = z.strictObject({
  q: z.string().trim().max(100).optional(),
  role: z.enum(["owner", ...MANAGEABLE_ROLES]).optional(),
  status: z.enum(["active", "disabled"]).optional(),
  locationId: z.uuid().optional(),
  ...PageQuery,
});
export const InvitationListQuery = z.strictObject({
  q: z.string().trim().max(100).optional(),
  status: z.enum(["pending", "expired", "accepted", "revoked"]).optional(),
  ...PageQuery,
});
export const InviteInput = z.strictObject({
  email: z.email().max(254),
  displayName: z.string().trim().min(1).max(80).nullish(),
  role: Role,
  locationId: z.uuid(),
});
export const RoleChangeInput = z.strictObject({
  role: Role,
  /** The role the caller was looking at: a concurrent change is reported instead of silently overwritten. */
  currentRole: z.enum(["owner", ...MANAGEABLE_ROLES]),
});
export const AddBranchInput = z.strictObject({ locationId: z.uuid(), role: Role });
export const AccessInput = z.strictObject({ reason });

// ---------------------------------------------------------------- scope

interface Branch {
  id: string;
  name: string;
}

/** Branches of the caller's restaurant where the caller holds an ACTIVE membership that grants staff.manage. */
async function managedBranches(tx: Tx, ctx: StaffContext): Promise<Branch[]> {
  const rows = await tx
    .selectFrom("location_memberships as m")
    .innerJoin("locations as l", (j) =>
      j.onRef("l.id", "=", "m.location_id").onRef("l.tenant_id", "=", "m.tenant_id"),
    )
    .select(["l.id", "l.name", "m.role"])
    .where("m.tenant_id", "=", ctx.tenantId)
    .where("m.user_id", "=", ctx.userId)
    .where("m.status", "=", "active")
    .orderBy("l.created_at")
    .orderBy("l.id")
    .execute();
  return rows
    .filter((r) => permissionsFor(r.role).has("staff.manage"))
    .map((r) => ({ id: r.id, name: r.name }));
}

function assertAssignable(ctx: StaffContext, role: StaffRole): asserts role is ManageableRole {
  if (!(MANAGEABLE_ROLES as readonly string[]).includes(role) || !coversRole(ctx.permissions, role))
    throw roleNotAllowed();
}

function likePattern(q: string): string {
  return `%${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Active (not revoked) staff sessions of one person at one branch: their sockets are dropped after a change. */
async function sessionsAt(tx: Tx, tenantId: string, locationId: string, userId: string) {
  return (
    await tx
      .selectFrom("staff_sessions")
      .select("id")
      .where("tenant_id", "=", tenantId)
      .where("location_id", "=", locationId)
      .where("user_id", "=", userId)
      .where("revoked_at", "is", null)
      .execute()
  ).map((s) => s.id);
}

function run<T>(deps: AppDeps, ctx: StaffContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  requirePermission(ctx, "staff.manage");
  return withTenantTransaction(deps.db, { tenantId: ctx.tenantId }, fn);
}

// ---------------------------------------------------------------- reads

export interface MembershipView {
  locationId: string;
  locationName: string;
  role: StaffRole;
  status: "active" | "disabled";
  disabledAt: string | null;
  disabledReason: string | null;
  createdAt: string;
}
export interface MemberView {
  userId: string;
  displayName: string;
  email: string;
  isSelf: boolean;
  /** Has an owner membership at one of the caller's branches: shown, but managed by FORRES. */
  isOwner: boolean;
  memberships: MembershipView[];
}

async function membershipsOf(
  tx: Tx,
  ctx: StaffContext,
  userIds: string[],
  branches: Branch[],
): Promise<Map<string, MembershipView[]>> {
  const out = new Map<string, MembershipView[]>();
  if (userIds.length === 0) return out;
  const names = new Map(branches.map((b) => [b.id, b.name]));
  const rows = await tx
    .selectFrom("location_memberships")
    .select([
      "user_id",
      "location_id",
      "role",
      "status",
      "disabled_at",
      "disabled_reason",
      "created_at",
    ])
    .where("tenant_id", "=", ctx.tenantId)
    .where("user_id", "in", userIds)
    .where(
      "location_id",
      "in",
      branches.map((b) => b.id),
    )
    .orderBy("created_at")
    .execute();
  for (const r of rows) {
    const list = out.get(r.user_id) ?? [];
    list.push({
      locationId: r.location_id,
      locationName: names.get(r.location_id) ?? "",
      role: r.role,
      status: r.status,
      disabledAt: r.disabled_at?.toISOString() ?? null,
      disabledReason: r.disabled_reason,
      createdAt: r.created_at.toISOString(),
    });
    out.set(r.user_id, list);
  }
  return out;
}

export async function listBranches(deps: AppDeps, ctx: StaffContext): Promise<Branch[]> {
  return run(deps, ctx, (tx) => managedBranches(tx, ctx));
}

export async function listMembers(
  deps: AppDeps,
  ctx: StaffContext,
  query: z.infer<typeof MemberListQuery>,
): Promise<{ members: MemberView[]; total: number; page: number; pageSize: number }> {
  return run(deps, ctx, async (tx) => {
    const branches = await managedBranches(tx, ctx);
    if (query.locationId && !branches.some((b) => b.id === query.locationId))
      throw Errors.notFound("branch");
    const ids = query.locationId ? [query.locationId] : branches.map((b) => b.id);
    if (ids.length === 0) return { members: [], total: 0, ...query };

    let base = tx
      .selectFrom("location_memberships as m")
      .innerJoin("users as u", "u.id", "m.user_id")
      .where("m.tenant_id", "=", ctx.tenantId)
      .where("m.location_id", "in", ids);
    if (query.role) base = base.where("m.role", "=", query.role);
    if (query.status) base = base.where("m.status", "=", query.status);
    if (query.q) {
      const p = likePattern(query.q);
      base = base.where((eb) =>
        eb.or([
          eb(eb.fn("lower", ["u.email"]), "like", p),
          eb(eb.fn("lower", ["u.display_name"]), "like", p),
        ]),
      );
    }
    const count = await base
      .select((eb) => eb.fn.count<string>("u.id").distinct().as("n"))
      .executeTakeFirstOrThrow();
    const users = await base
      .select(["u.id", "u.display_name", "u.email"])
      .groupBy(["u.id", "u.display_name", "u.email"])
      .orderBy("u.display_name")
      .orderBy("u.id")
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize)
      .execute();
    const memberships = await membershipsOf(
      tx,
      ctx,
      users.map((u) => u.id),
      branches,
    );
    return {
      members: users.map((u) => {
        const list = memberships.get(u.id) ?? [];
        return {
          userId: u.id,
          displayName: u.display_name,
          email: u.email,
          isSelf: u.id === ctx.userId,
          isOwner: list.some((m) => m.role === "owner"),
          memberships: list,
        };
      }),
      total: Number(count.n),
      page: query.page,
      pageSize: query.pageSize,
    };
  });
}

/**
 * Whether the caller may issue a reset link for this person. Never says WHICH other restaurant someone works at;
 * the reason is one of: allowed, self, owner, other_workplaces.
 */
type ResetEligibility = "allowed" | "self" | "owner" | "other_workplaces";

async function resetEligibility(
  tx: Tx,
  ctx: StaffContext,
  userId: string,
  branches: Branch[],
): Promise<ResetEligibility> {
  if (userId === ctx.userId) return "self";
  const here = await tx
    .selectFrom("location_memberships")
    .select(["location_id", "role"])
    .where("tenant_id", "=", ctx.tenantId)
    .where("user_id", "=", userId)
    .execute();
  if (here.some((m) => m.role === "owner")) return "owner";
  const managed = new Set(branches.map((b) => b.id));
  if (here.some((m) => !managed.has(m.location_id))) return "other_workplaces";
  // Memberships at OTHER restaurants are invisible to this tenant's context (RLS). Look at the target's own rows
  // for this one boolean only, then restore the context. Nothing about those rows leaves this function.
  await sql`SELECT set_config('app.user_id', ${userId}, true)`.execute(tx);
  try {
    const elsewhere = await tx
      .selectFrom("location_memberships")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("user_id", "=", userId)
      .where("tenant_id", "<>", ctx.tenantId)
      .executeTakeFirstOrThrow();
    return Number(elsewhere.n) > 0 ? "other_workplaces" : "allowed";
  } finally {
    await sql`SELECT set_config('app.user_id', '', true)`.execute(tx);
  }
}

export async function getMember(
  deps: AppDeps,
  ctx: StaffContext,
  userId: string,
): Promise<
  MemberView & {
    passwordReset: ResetEligibility;
    invitations: Awaited<ReturnType<typeof listInvitations>>["invitations"];
  }
> {
  const member = await run(deps, ctx, async (tx) => {
    const branches = await managedBranches(tx, ctx);
    const user = await tx
      .selectFrom("users")
      .select(["id", "display_name", "email"])
      .where("id", "=", userId)
      .executeTakeFirst();
    const list = user
      ? ((await membershipsOf(tx, ctx, [user.id], branches)).get(user.id) ?? [])
      : [];
    if (!user || list.length === 0) throw Errors.notFound("staff member");
    return {
      userId: user.id,
      displayName: user.display_name,
      email: user.email,
      isSelf: user.id === ctx.userId,
      isOwner: list.some((m) => m.role === "owner"),
      memberships: list,
      passwordReset: await resetEligibility(tx, ctx, user.id, branches),
    };
  });
  const invitations = await listInvitations(deps, ctx, {
    q: member.email,
    page: 1,
    pageSize: 20,
  });
  return {
    ...member,
    invitations: invitations.invitations.filter(
      (i) => i.email.toLowerCase() === member.email.toLowerCase(),
    ),
  };
}

export interface InvitationView {
  id: string;
  email: string;
  displayName: string | null;
  role: StaffRole;
  locationId: string;
  locationName: string;
  status: "pending" | "expired" | "accepted" | "revoked";
  issuedBy: "platform" | "staff";
  expiresAt: string;
  createdAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
}

export async function listInvitations(
  deps: AppDeps,
  ctx: StaffContext,
  query: z.infer<typeof InvitationListQuery>,
): Promise<{ invitations: InvitationView[]; total: number; page: number; pageSize: number }> {
  const now = serverNow(deps);
  return run(deps, ctx, async (tx) => {
    const branches = await managedBranches(tx, ctx);
    if (branches.length === 0) return { invitations: [], total: 0, ...query };
    const names = new Map(branches.map((b) => [b.id, b.name]));
    let base = tx
      .selectFrom("user_invitations")
      .where("tenant_id", "=", ctx.tenantId)
      .where(
        "location_id",
        "in",
        branches.map((b) => b.id),
      );
    if (query.status === "accepted") base = base.where("accepted_at", "is not", null);
    else if (query.status === "revoked") base = base.where("revoked_at", "is not", null);
    else if (query.status) {
      base = base.where("accepted_at", "is", null).where("revoked_at", "is", null);
      base = base.where("expires_at", query.status === "pending" ? ">" : "<=", now);
    }
    if (query.q) {
      const p = likePattern(query.q);
      base = base.where((eb) =>
        eb.or([
          eb(eb.fn("lower", ["email"]), "like", p),
          eb(eb.fn("lower", ["display_name"]), "like", p),
        ]),
      );
    }
    const count = await base
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .executeTakeFirstOrThrow();
    // Never the token hash: it is not selected.
    const rows = await base
      .select([
        "id",
        "email",
        "display_name",
        "role",
        "location_id",
        "issued_by_kind",
        "expires_at",
        "created_at",
        "accepted_at",
        "revoked_at",
      ])
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize)
      .execute();
    return {
      invitations: rows.map((r) => ({
        id: r.id,
        email: r.email,
        displayName: r.display_name,
        role: r.role,
        locationId: r.location_id,
        locationName: names.get(r.location_id) ?? "",
        status: r.accepted_at
          ? "accepted"
          : r.revoked_at
            ? "revoked"
            : r.expires_at > now
              ? "pending"
              : "expired",
        issuedBy: r.issued_by_kind,
        expiresAt: r.expires_at.toISOString(),
        createdAt: r.created_at.toISOString(),
        acceptedAt: r.accepted_at?.toISOString() ?? null,
        revokedAt: r.revoked_at?.toISOString() ?? null,
      })),
      total: Number(count.n),
      page: query.page,
      pageSize: query.pageSize,
    };
  });
}

// ---------------------------------------------------------------- invitations

export async function inviteStaff(
  deps: AppDeps,
  ctx: StaffContext,
  input: z.infer<typeof InviteInput>,
): Promise<IssuedInvitation> {
  assertAssignable(ctx, input.role);
  const now = serverNow(deps);
  return run(deps, ctx, async (tx) => {
    const branches = await managedBranches(tx, ctx);
    if (!branches.some((b) => b.id === input.locationId)) throw Errors.notFound("branch");
    const inv = await createInvitation(tx, deps.config, now, {
      tenantId: ctx.tenantId,
      locationId: input.locationId,
      email: input.email,
      role: input.role,
      displayName: input.displayName ?? null,
      issuedBy: { kind: "staff", id: ctx.userId },
    });
    await recordAudit(tx, ctx, {
      action: "staff.invitation.issued",
      targetType: "user_invitation",
      targetId: inv.invitationId,
      metadata: {
        locationId: input.locationId,
        email: inv.email,
        role: inv.role,
        expiresAt: inv.expiresAt,
        superseded: inv.supersededIds,
      },
    });
    return publicInvitation(inv);
  });
}

/** An invitation of one of the caller's branches, locked. Owner invitations are FORRES's. */
async function loadInvitation(tx: Tx, ctx: StaffContext, invitationId: string) {
  const branches = await managedBranches(tx, ctx);
  const inv = await tx
    .selectFrom("user_invitations")
    .select([
      "id",
      "location_id",
      "email",
      "display_name",
      "role",
      "accepted_at",
      "revoked_at",
      "expires_at",
    ])
    .where("id", "=", invitationId)
    .where("tenant_id", "=", ctx.tenantId)
    .forUpdate()
    .executeTakeFirst();
  if (!inv || !branches.some((b) => b.id === inv.location_id)) throw Errors.notFound("invitation");
  if (inv.role === "owner") throw ownerProtected();
  return inv;
}

export async function revokeStaffInvitation(
  deps: AppDeps,
  ctx: StaffContext,
  invitationId: string,
): Promise<void> {
  const now = serverNow(deps);
  await run(deps, ctx, async (tx) => {
    const inv = await loadInvitation(tx, ctx, invitationId);
    if (inv.accepted_at || inv.revoked_at)
      throw Errors.conflict("invitation_closed", "This invitation is no longer open");
    await tx
      .updateTable("user_invitations")
      .set({ revoked_at: now })
      .where("id", "=", inv.id)
      .execute();
    await recordAudit(tx, ctx, {
      action: "staff.invitation.revoked",
      targetType: "user_invitation",
      targetId: inv.id,
      metadata: { locationId: inv.location_id, email: inv.email, role: inv.role },
    });
  });
}

/** Issues a NEW link for the same person, branch and role (the old one, if still open, is superseded). */
export async function reissueStaffInvitation(
  deps: AppDeps,
  ctx: StaffContext,
  invitationId: string,
): Promise<IssuedInvitation> {
  const now = serverNow(deps);
  return run(deps, ctx, async (tx) => {
    const inv = await loadInvitation(tx, ctx, invitationId);
    if (inv.accepted_at)
      throw Errors.conflict("invitation_closed", "This invitation was already accepted");
    assertAssignable(ctx, inv.role);
    const next = await createInvitation(tx, deps.config, now, {
      tenantId: ctx.tenantId,
      locationId: inv.location_id,
      email: inv.email,
      role: inv.role,
      displayName: inv.display_name,
      issuedBy: { kind: "staff", id: ctx.userId },
    });
    await recordAudit(tx, ctx, {
      action: "staff.invitation.issued",
      targetType: "user_invitation",
      targetId: next.invitationId,
      metadata: {
        locationId: inv.location_id,
        email: next.email,
        role: next.role,
        expiresAt: next.expiresAt,
        reissuedFrom: inv.id,
        superseded: next.supersededIds,
      },
    });
    return publicInvitation(next);
  });
}

// ---------------------------------------------------------------- memberships

/** The target membership, locked, after every scope and protection check. */
async function loadTarget(tx: Tx, ctx: StaffContext, userId: string, locationId: string) {
  const branches = await managedBranches(tx, ctx);
  if (!branches.some((b) => b.id === locationId)) throw Errors.notFound("staff member");
  const m = await tx
    .selectFrom("location_memberships")
    .select(["role", "status"])
    .where("tenant_id", "=", ctx.tenantId)
    .where("location_id", "=", locationId)
    .where("user_id", "=", userId)
    .forUpdate()
    .executeTakeFirst();
  if (!m) throw Errors.notFound("staff member");
  if (userId === ctx.userId) throw selfChange();
  if (m.role === "owner") throw ownerProtected();
  return m;
}

export async function changeRole(
  deps: AppDeps,
  ctx: StaffContext,
  userId: string,
  locationId: string,
  input: z.infer<typeof RoleChangeInput>,
): Promise<{ changed: boolean; role: StaffRole }> {
  assertAssignable(ctx, input.role);
  const result = await run(deps, ctx, async (tx) => {
    const m = await loadTarget(tx, ctx, userId, locationId);
    if (m.role !== input.currentRole)
      throw Errors.conflict(
        "membership_changed",
        "This person's role was changed by someone else",
        {
          currentRole: m.role,
        },
      );
    if (m.role === input.role) return { changed: false, sessions: [] as string[] };
    await tx
      .updateTable("location_memberships")
      .set({ role: input.role })
      .where("tenant_id", "=", ctx.tenantId)
      .where("location_id", "=", locationId)
      .where("user_id", "=", userId)
      .execute();
    await recordAudit(tx, ctx, {
      action: "staff.role.changed",
      targetType: "user",
      targetId: userId,
      metadata: { locationId, before: { role: m.role }, after: { role: input.role } },
    });
    return { changed: true, sessions: await sessionsAt(tx, ctx.tenantId, locationId, userId) };
  });
  // Sockets joined rooms for the OLD role: drop them; the reconnect joins the new role's rooms.
  for (const id of result.sessions) deps.realtime?.disconnectStaffSession(id);
  return { changed: result.changed, role: input.role };
}

export async function addBranch(
  deps: AppDeps,
  ctx: StaffContext,
  userId: string,
  input: z.infer<typeof AddBranchInput>,
): Promise<void> {
  assertAssignable(ctx, input.role);
  await run(deps, ctx, async (tx) => {
    const branches = await managedBranches(tx, ctx);
    if (!branches.some((b) => b.id === input.locationId)) throw Errors.notFound("branch");
    // Only people who already work at one of the caller's branches can be given another one directly; anyone else
    // is invited (and proves ownership of their account when accepting).
    const existing = await tx
      .selectFrom("location_memberships")
      .select(["location_id", "role"])
      .where("tenant_id", "=", ctx.tenantId)
      .where("user_id", "=", userId)
      .where(
        "location_id",
        "in",
        branches.map((b) => b.id),
      )
      .execute();
    if (existing.length === 0) throw Errors.notFound("staff member");
    if (userId === ctx.userId) throw selfChange();
    if (existing.some((m) => m.role === "owner")) throw ownerProtected();
    try {
      await tx
        .insertInto("location_memberships")
        .values({
          tenant_id: ctx.tenantId,
          location_id: input.locationId,
          user_id: userId,
          role: input.role,
        })
        .execute();
    } catch (err) {
      if ((err as { code?: string }).code === UNIQUE_VIOLATION)
        throw Errors.conflict("already_member", "This person already has access to this branch");
      throw err;
    }
    await recordAudit(tx, ctx, {
      action: "staff.membership.added",
      targetType: "user",
      targetId: userId,
      metadata: { locationId: input.locationId, role: input.role },
    });
  });
}

export async function setMembershipAccess(
  deps: AppDeps,
  ctx: StaffContext,
  userId: string,
  locationId: string,
  action: "disable" | "enable",
  input: z.infer<typeof AccessInput>,
): Promise<{ changed: boolean; revokedSessions: number }> {
  const now = serverNow(deps);
  const result = await run(deps, ctx, async (tx) => {
    const m = await loadTarget(tx, ctx, userId, locationId);
    const target = action === "disable" ? "disabled" : "active";
    if (m.status === target) return { changed: false, revoked: [] as string[] };
    await tx
      .updateTable("location_memberships")
      .set(
        action === "disable"
          ? { status: "disabled", disabled_at: now, disabled_reason: input.reason }
          : { status: "active", disabled_at: null, disabled_reason: null },
      )
      .where("tenant_id", "=", ctx.tenantId)
      .where("location_id", "=", locationId)
      .where("user_id", "=", userId)
      .execute();
    const revoked =
      action === "disable"
        ? (
            await tx
              .updateTable("staff_sessions")
              .set({ revoked_at: now })
              .where("tenant_id", "=", ctx.tenantId)
              .where("location_id", "=", locationId)
              .where("user_id", "=", userId)
              .where("revoked_at", "is", null)
              .returning("id")
              .execute()
          ).map((s) => s.id)
        : [];
    await recordAudit(tx, ctx, {
      action: action === "disable" ? "staff.membership.disabled" : "staff.membership.enabled",
      targetType: "user",
      targetId: userId,
      metadata: {
        locationId,
        role: m.role,
        reason: input.reason,
        before: { status: m.status },
        after: { status: target },
        sessionsRevoked: revoked.length,
      },
    });
    return { changed: true, revoked };
  });
  for (const id of result.revoked) deps.realtime?.disconnectStaffSession(id);
  return { changed: result.changed, revokedSessions: result.revoked.length };
}

// ---------------------------------------------------------------- password reset

export async function issueStaffPasswordReset(
  deps: AppDeps,
  ctx: StaffContext,
  userId: string,
): Promise<{ resetUrl: string; expiresAt: string }> {
  requirePermission(ctx, "staff.manage");
  await deps.limits.resetLinkIssuePerUser(userId);
  const now = serverNow(deps);
  return run(deps, ctx, async (tx) => {
    const branches = await managedBranches(tx, ctx);
    const visible = await tx
      .selectFrom("location_memberships")
      .select("location_id")
      .where("tenant_id", "=", ctx.tenantId)
      .where("user_id", "=", userId)
      .where(
        "location_id",
        "in",
        branches.map((b) => b.id),
      )
      .executeTakeFirst();
    if (!visible) throw Errors.notFound("staff member");
    const eligibility = await resetEligibility(tx, ctx, userId, branches);
    if (eligibility === "self") throw selfChange();
    if (eligibility === "owner") throw ownerProtected();
    if (eligibility !== "allowed")
      throw new AppError(
        403,
        "staff_reset_not_allowed",
        "This account's password cannot be reset by this restaurant",
      );
    const user = await tx
      .selectFrom("users")
      .select("status")
      .where("id", "=", userId)
      .executeTakeFirstOrThrow();
    if (user.status !== "active")
      throw new AppError(409, "user_disabled", "This account is disabled");
    const link = await createPasswordResetLink(tx, deps.config, now, {
      userId,
      tenantId: ctx.tenantId,
      issuedBy: { kind: "staff", id: ctx.userId },
    });
    await recordAudit(tx, ctx, {
      action: "staff.password_reset.issued",
      targetType: "user",
      targetId: userId,
      metadata: { resetTokenId: link.resetTokenId, expiresAt: link.expiresAt },
    });
    return { resetUrl: link.resetUrl, expiresAt: link.expiresAt };
  });
}

// ---------------------------------------------------------------- denied attempts

/** Records a refused staff-management attempt (who tried what) in the restaurant audit trail. */
export async function recordDenied(
  deps: AppDeps,
  ctx: StaffContext,
  attempt: { code: string; method: string; route: string },
): Promise<void> {
  await withTenantTransaction(deps.db, { tenantId: ctx.tenantId }, (tx) =>
    recordAudit(tx, ctx, { action: "staff.access_denied", metadata: attempt }),
  );
}
