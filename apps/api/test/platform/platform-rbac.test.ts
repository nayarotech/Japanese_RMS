/**
 * Platform RBAC matrix (04-platform-admin-spec.md "Roles and permissions"): every implemented route × every role.
 * Expected: allowed -> not 403 (the use case runs); denied -> 403 `forbidden` with the missing permission, audited.
 * Sensitive actions additionally need step-up (tested separately for allowed roles).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PLATFORM_ROLE_PERMISSIONS,
  type PlatformRole,
} from "../../src/modules/platform-admin/domain/permissions.js";
import { type Harness, createHarness } from "../helpers/harness.js";
import {
  type OperatorClient,
  type TestOperator,
  createPlatformBrand,
  reauth,
  restaurantInput,
  setupOperator,
  signInOperator,
} from "../helpers/platform.js";

let h: Harness;
let brandId: string;
const ops = {} as Record<PlatformRole, { op: TestOperator; client: OperatorClient }>;
let tenantId: string;
let locationId: string;
let ownerUserId: string;
let invitationId: string;

beforeAll(async () => {
  h = await createHarness({ platform: true });
  brandId = await createPlatformBrand(h);
  for (const role of ["super_admin", "operations_admin", "support"] as const) {
    const op = await setupOperator(h, role);
    ops[role] = { op, client: await signInOperator(h, op) };
  }
  const r = await ops.super_admin.client.post("/restaurants", restaurantInput(brandId), {
    "Idempotency-Key": randomUUID(),
  });
  tenantId = r.body.tenantId;
  locationId = r.body.locationId;
  invitationId = r.body.invitation.invitationId;
  // An activated owner, for the reset-link route.
  const token = (r.body.invitation.activationUrl as string).split("#")[1];
  const accepted = await (
    await import("supertest")
  )
    .default(h.app)
    .post("/api/v1/public/invitations/accept")
    .set("Origin", "http://localhost:3000")
    .send({ token, password: "owner-password-123456" });
  expect(accepted.status).toBe(200);
  const owner = await h.migratorDb
    .selectFrom("users")
    .select("id")
    .where("email", "=", accepted.body.email)
    .executeTakeFirstOrThrow();
  ownerUserId = owner.id;
});
afterAll(async () => h.close());

interface Route {
  name: string;
  permission: string;
  call: (c: OperatorClient) => Promise<{ status: number; body: { error?: { code: string } } }>;
}

const ROUTES: Route[] = [
  { name: "GET /dashboard", permission: "platform.view", call: (c) => c.get("/dashboard") },
  { name: "GET /brands", permission: "platform.view", call: (c) => c.get("/brands") },
  { name: "GET /invitations", permission: "platform.view", call: (c) => c.get("/invitations") },
  {
    name: "PATCH /restaurants/:id",
    permission: "restaurants.edit",
    call: (c) => c.patch(`/restaurants/${tenantId}`, { version: 999_999, notes: "rbac" }),
  },
  {
    name: "POST /restaurants/:id/accounts/:userId/disable",
    permission: "accounts.manage",
    call: (c) =>
      c.post(`/restaurants/${tenantId}/accounts/${ownerUserId}/disable`, { reason: "rbac test" }),
  },
  {
    name: "POST /restaurants/:id/accounts/:userId/enable",
    permission: "accounts.manage",
    call: (c) =>
      c.post(`/restaurants/${tenantId}/accounts/${ownerUserId}/enable`, { reason: "rbac test" }),
  },
  {
    name: "POST /subscriptions/:id/suspend",
    permission: "subscriptions.manage",
    call: (c) => c.post(`/subscriptions/${randomUUID()}/suspend`, { reason: "rbac test" }),
  },
  {
    name: "POST /subscriptions/:id/reactivate",
    permission: "subscriptions.manage",
    call: (c) => c.post(`/subscriptions/${randomUUID()}/reactivate`, { reason: "rbac test" }),
  },
  { name: "GET /plans", permission: "platform.view", call: (c) => c.get("/plans") },
  { name: "GET /restaurants", permission: "platform.view", call: (c) => c.get("/restaurants") },
  {
    name: "GET /restaurants/:id",
    permission: "platform.view",
    call: (c) => c.get(`/restaurants/${tenantId}`),
  },
  {
    name: "GET /audit",
    permission: "platform.view",
    call: (c) => c.get(`/audit?tenantId=${tenantId}`),
  },
  {
    name: "POST /restaurants",
    permission: "restaurants.create",
    call: (c) =>
      c.post("/restaurants", restaurantInput(brandId), { "Idempotency-Key": randomUUID() }),
  },
  {
    name: "POST /restaurants/:id/branches",
    permission: "restaurants.create",
    call: (c) =>
      c.post(
        `/restaurants/${tenantId}/branches`,
        {
          branch: { name: `支店 ${randomUUID().slice(0, 4)}` },
          subscription: { planCode: "basic" },
        },
        { "Idempotency-Key": randomUUID() },
      ),
  },
  {
    name: "POST /branches/:id/subscription",
    permission: "subscriptions.manage",
    call: (c) => c.post(`/branches/${locationId}/subscription`, { planCode: "basic" }),
  },
  {
    name: "POST /restaurants/:id/invitations",
    permission: "accounts.invite",
    call: (c) =>
      c.post(`/restaurants/${tenantId}/invitations`, {
        locationId,
        email: `invitee-${randomUUID().slice(0, 6)}@restaurant.example.test`,
      }),
  },
  {
    name: "DELETE /invitations/:id",
    permission: "accounts.invite",
    call: (c) => c.del(`/invitations/${invitationId}`),
  },
  {
    name: "POST /users/:id/password-reset-link",
    permission: "accounts.manage",
    call: (c) => c.post(`/users/${ownerUserId}/password-reset-link`),
  },
  {
    name: "POST /restaurants/:id/suspend",
    permission: "restaurants.suspend",
    call: (c) =>
      c.post(`/restaurants/${tenantId}/suspend`, { reason: "rbac test", confirmName: "WRONG" }),
  },
  {
    name: "POST /restaurants/:id/reactivate",
    permission: "restaurants.suspend",
    call: (c) => c.post(`/restaurants/${tenantId}/reactivate`, { reason: "rbac test" }),
  },
];

const MATRIX = (["super_admin", "operations_admin", "support"] as const).flatMap((role) =>
  ROUTES.map((r) => [role, r.name, r] as const),
);

describe("RBAC matrix (route × role)", () => {
  it.each(MATRIX)("%s → %s", async (role, _name, route) => {
    const allowed = (PLATFORM_ROLE_PERMISSIONS[role] as readonly string[]).includes(
      route.permission,
    );
    // Fresh step-up so allowed sensitive routes reach their business checks.
    await reauth(h, ops[role].op, ops[role].client);
    const res = await route.call(ops[role].client);
    if (allowed) {
      expect(res.status, `${role} ${route.name}: ${JSON.stringify(res.body)}`).not.toBe(403);
      expect(res.status).toBeLessThan(500);
    } else {
      expect(res.status, `${role} ${route.name}: ${JSON.stringify(res.body)}`).toBe(403);
      expect(res.body.error?.code).toBe("forbidden");
    }
  });
});

describe("role specifics from the spec", () => {
  it("Support cannot provision, change plans, suspend or issue reset links, but can view and invite", () => {
    const support = PLATFORM_ROLE_PERMISSIONS.support;
    expect([...support].sort()).toEqual(["accounts.invite", "platform.view"]);
  });

  it("only Super Admin holds operator management and entitlement overrides", () => {
    expect(PLATFORM_ROLE_PERMISSIONS.super_admin).toContain("operators.manage");
    expect(PLATFORM_ROLE_PERMISSIONS.super_admin).toContain("entitlements.override");
    expect(PLATFORM_ROLE_PERMISSIONS.super_admin).toContain("restaurants.close");
    expect(PLATFORM_ROLE_PERMISSIONS.operations_admin).not.toContain("operators.manage");
    expect(PLATFORM_ROLE_PERMISSIONS.operations_admin).not.toContain("entitlements.override");
    expect(PLATFORM_ROLE_PERMISSIONS.operations_admin).not.toContain("restaurants.close");
  });

  it("denied attempts are written to the platform audit trail", async () => {
    await ops.support.client.post("/restaurants", restaurantInput(brandId), {
      "Idempotency-Key": randomUUID(),
    });
    const denied = await h.migratorDb
      .selectFrom("platform_audit_events")
      .select(["action", "outcome", "after"])
      .where("operator_id", "=", ops.support.op.id)
      .where("outcome", "=", "denied")
      .execute();
    expect(denied.length).toBeGreaterThan(0);
    expect(
      denied.some((d) => (d.after as { permission?: string }).permission === "restaurants.create"),
    ).toBe(true);
  });

  it("allowed sensitive actions still require step-up", async () => {
    const { op, client } = ops.operations_admin;
    await h.migratorDb
      .updateTable("platform_sessions")
      .set({ reauth_at: new Date(Date.now() - 11 * 60_000) })
      .where("operator_id", "=", op.id)
      .execute();
    for (const call of [
      client.post(`/restaurants/${tenantId}/suspend`, { reason: "test", confirmName: "x" }),
      client.post(`/restaurants/${tenantId}/reactivate`, { reason: "test" }),
      client.post(`/branches/${locationId}/subscription`, { planCode: "basic" }),
    ]) {
      const res = await call;
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("reauth_required");
    }
  });
});
