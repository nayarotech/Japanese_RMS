/**
 * Restaurant staff management (Phase 2C, audit B-05, pilot checklist S-1..S-5): owners manage their own employees.
 *
 * Fixture:
 *   Restaurant 1 = branch A (owner, manager, cashier, waiter, kitchen) + branch A2 (its own five accounts).
 *     A's owner is ALSO an owner at A2 (multi-branch owner); A2's own owner is owner at A2 only.
 *   Restaurant 2 = R2 (five accounts): a different tenant, for cross-restaurant identities and isolation.
 * Everything runs against real PostgreSQL (runtime role, RLS on) and real Redis; sockets are real Socket.IO.
 */
import { randomUUID } from "node:crypto";
import { type Server as HttpServer, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type Socket, io as connect } from "socket.io-client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type TenantFixture,
  addBranchFixture,
} from "../../src/infrastructure/database/fixtures.js";
import { createRedis } from "../../src/infrastructure/redis/redis.js";
import {
  type RealtimeControl,
  createSocketServer,
} from "../../src/infrastructure/websocket/socket-server.js";
import { type StaffClient, loginStaff } from "../helpers/clients.js";
import { type Harness, ORIGIN, TEST_PASSWORD, createHarness } from "../helpers/harness.js";
import { tokenOf } from "../helpers/platform.js";

let h: Harness;
let A: TenantFixture;
let A2: TenantFixture;
let R2: TenantFixture;
let owner: StaffClient; // A's owner, signed in at A (also owner at A2)
let a2Owner: StaffClient; // A2's own owner (A2 only)
let r2Owner: StaffClient;

let http: HttpServer;
let rt: RealtimeControl;
let socketUrl: string;
let redisPub: ReturnType<typeof createRedis>;
let redisSub: ReturnType<typeof createRedis>;
const sockets: Socket[] = [];

const STAFF_PASSWORD = "staff-password-123456";

const pub = (path: string, body: object) =>
  request(h.app).post(`/api/v1/public${path}`).set("Origin", ORIGIN).send(body);
const lookup = (token: string) => pub("/invitations/lookup", { token });
const accept = (token: string, password = STAFF_PASSWORD, extra: object = {}) =>
  pub("/invitations/accept", { token, password, ...extra });
const rawLogin = (email: string, password = STAFF_PASSWORD, locationId?: string) =>
  request(h.app)
    .post("/api/v1/auth/login")
    .set("Origin", ORIGIN)
    .send({ email, password, ...(locationId ? { locationId } : {}) });

const uniqueEmail = (label: string) => `${label}-${randomUUID().slice(0, 8)}@staff.example.test`;

/** Owner invites `email` as `role` at `locationId`; the new person activates; returns their user id. */
async function hire(
  by: StaffClient,
  role: string,
  locationId: string,
  email = uniqueEmail(role),
): Promise<{ email: string; userId: string }> {
  const inv = await by.post("/staff/invitations", { email, role, locationId, displayName: role });
  expect(inv.status, JSON.stringify(inv.body)).toBe(201);
  const res = await accept(tokenOf(inv.body.activationUrl as string));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const user = await h.migratorDb
    .selectFrom("users")
    .select("id")
    .where("email", "=", email)
    .executeTakeFirstOrThrow();
  return { email, userId: user.id };
}

async function auditActions(tenantId: string): Promise<{ action: string; metadata: unknown }[]> {
  return h.asTenant(tenantId, (tx) =>
    tx.selectFrom("audit_events").select(["action", "metadata"]).orderBy("created_at").execute(),
  );
}

function socketFor(cookie: string): Socket {
  const s = connect(socketUrl, {
    path: "/socket.io",
    transports: ["websocket"],
    extraHeaders: { cookie },
    reconnection: false,
    forceNew: true,
  });
  sockets.push(s);
  return s;
}
const connected = (s: Socket) =>
  new Promise<void>((resolve, reject) => {
    s.once("session.ready", () => resolve());
    s.once("connect_error", (e) => reject(e));
  });
const disconnected = (s: Socket) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("socket was not disconnected")), 3000);
    s.once("disconnect", () => {
      clearTimeout(t);
      resolve();
    });
  });

beforeAll(async () => {
  h = await createHarness();
  A = await h.fixture({ planCode: "standard" });
  A2 = await addBranchFixture(h.migratorDb, A, {
    slug: randomUUID().slice(0, 8),
    password: TEST_PASSWORD,
    alsoMembers: [{ userId: A.users.owner.id, role: "owner" }],
  });
  R2 = await h.fixture();
  owner = await loginStaff(h.app, A.users.owner.email, TEST_PASSWORD, {
    locationId: A.locationId,
  });
  a2Owner = await loginStaff(h.app, A2.users.owner.email, TEST_PASSWORD);
  r2Owner = await loginStaff(h.app, R2.users.owner.email, TEST_PASSWORD);

  redisPub = createRedis(h.deps.config, "test-pub");
  redisSub = createRedis(h.deps.config, "test-sub");
  http = createServer(h.app);
  rt = createSocketServer(http, h.deps, { pub: redisPub, sub: redisSub });
  h.deps.realtime = rt;
  await new Promise<void>((resolve) => http.listen(0, resolve));
  socketUrl = `http://127.0.0.1:${String((http.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  for (const s of sockets) s.disconnect();
  await rt.io.close();
  await Promise.allSettled([redisPub.quit(), redisSub.quit()]);
  await h.close();
});

// =====================================================================================================================
describe("permissions: only owners manage staff, and never themselves or other owners", () => {
  it("the owner lists the staff of their branches, without any secret", async () => {
    const res = await owner.get(`/staff/members?locationId=${A.locationId}`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBeGreaterThanOrEqual(5);
    const emails = (res.body.members as { email: string }[]).map((m) => m.email);
    for (const role of ["owner", "manager", "cashier", "waiter", "kitchen"] as const)
      expect(emails).toContain(A.users[role].email);
    const me = (res.body.members as { userId: string; isSelf: boolean }[]).find(
      (m) => m.userId === A.users.owner.id,
    );
    expect(me?.isSelf).toBe(true);
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/password|argon2|token_hash|session/i);

    const branches = (await owner.get("/staff/branches")).body.branches as { id: string }[];
    expect(branches.map((b) => b.id).sort()).toEqual([A.locationId, A2.locationId].sort());
  });

  it.each(["manager", "cashier", "waiter", "kitchen"] as const)(
    "a %s cannot use staff management (and the attempt is audited)",
    async (role) => {
      const c = await loginStaff(h.app, A.users[role].email, TEST_PASSWORD);
      expect((await c.get("/staff/members")).status).toBe(403);
      expect((await c.get("/staff/invitations")).status).toBe(403);
      const inv = await c.post("/staff/invitations", {
        email: uniqueEmail("x"),
        role: "cashier",
        locationId: A.locationId,
      });
      expect(inv.status).toBe(403);
      const patch = await c.patch(
        `/staff/members/${A.users.waiter.id}/memberships/${A.locationId}`,
        { role: "manager", currentRole: "waiter" },
      );
      expect(patch.status).toBe(403);
      const me = (await c.get("/auth/me")).body as { permissions: string[] };
      expect(me.permissions).not.toContain("staff.manage");
      const audit = await auditActions(A.tenantId);
      expect(audit.some((e) => e.action === "staff.access_denied")).toBe(true);
    },
  );

  it("nobody can change, disable or reset themselves", async () => {
    const base = `/staff/members/${A.users.owner.id}/memberships/${A.locationId}`;
    const role = await owner.patch(base, { role: "cashier", currentRole: "owner" });
    expect(role.status).toBe(403);
    expect(role.body.error.code).toBe("staff_self_change");
    expect((await owner.post(`${base}/disable`, { reason: "test" })).body.error.code).toBe(
      "staff_self_change",
    );
    expect(
      (await owner.post(`/staff/members/${A.users.owner.id}/password-reset`)).body.error.code,
    ).toBe("staff_self_change");
  });

  it("owner accounts are FORRES's: another owner cannot be changed, disabled or reset", async () => {
    // A2's own owner is an owner where A's owner also owns: protected all the same.
    const base = `/staff/members/${A2.users.owner.id}/memberships/${A2.locationId}`;
    for (const res of [
      await owner.patch(base, { role: "cashier", currentRole: "owner" }),
      await owner.post(`${base}/disable`, { reason: "dispute" }),
      await owner.post(`/staff/members/${A2.users.owner.id}/password-reset`),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("staff_owner_protected");
    }
    // The last active owner of A stays active and an owner.
    const m = await h.asTenant(A.tenantId, (tx) =>
      tx
        .selectFrom("location_memberships")
        .select(["role", "status"])
        .where("location_id", "=", A.locationId)
        .where("role", "=", "owner")
        .execute(),
    );
    expect(m).toEqual([{ role: "owner", status: "active" }]);
  });

  it("the owner role can never be handed out through staff management", async () => {
    const inv = await owner.post("/staff/invitations", {
      email: uniqueEmail("owner"),
      role: "owner",
      locationId: A.locationId,
    });
    expect(inv.status).toBe(400);
    const promote = await owner.patch(
      `/staff/members/${A.users.manager.id}/memberships/${A.locationId}`,
      { role: "owner", currentRole: "manager" },
    );
    expect(promote.status).toBe(400);
    const add = await owner.post(`/staff/members/${A.users.cashier.id}/memberships`, {
      locationId: A2.locationId,
      role: "owner",
    });
    expect(add.status).toBe(400);
  });
});

// =====================================================================================================================
describe("isolation: restaurants and branches", () => {
  it("restaurant 2 cannot see or touch restaurant 1's staff or invitations", async () => {
    const list = await r2Owner.get(`/staff/members?locationId=${A.locationId}`);
    expect(list.status).toBe(404);
    const all = (await r2Owner.get("/staff/members?pageSize=100")).body.members as {
      email: string;
    }[];
    expect(all.map((m) => m.email)).not.toContain(A.users.cashier.email);
    expect((await r2Owner.get(`/staff/members/${A.users.cashier.id}`)).status).toBe(404);
    const invite = await r2Owner.post("/staff/invitations", {
      email: uniqueEmail("cross"),
      role: "cashier",
      locationId: A.locationId,
    });
    expect(invite.status).toBe(404);
    const disable = await r2Owner.post(
      `/staff/members/${A.users.cashier.id}/memberships/${A.locationId}/disable`,
      { reason: "attack" },
    );
    expect(disable.status).toBe(404);
    const issued = await owner.post("/staff/invitations", {
      email: uniqueEmail("victim"),
      role: "waiter",
      locationId: A.locationId,
    });
    expect((await r2Owner.del(`/staff/invitations/${issued.body.invitationId}`)).status).toBe(404);
    expect(
      (await r2Owner.post(`/staff/invitations/${issued.body.invitationId}/reissue`)).status,
    ).toBe(404);
    expect((await r2Owner.post(`/staff/members/${A.users.cashier.id}/password-reset`)).status).toBe(
      404,
    );
  });

  it("an owner of branch A2 only has no control over branch A", async () => {
    const branches = (await a2Owner.get("/staff/branches")).body.branches as { id: string }[];
    expect(branches.map((b) => b.id)).toEqual([A2.locationId]);
    expect((await a2Owner.get(`/staff/members?locationId=${A.locationId}`)).status).toBe(404);
    const role = await a2Owner.patch(
      `/staff/members/${A.users.waiter.id}/memberships/${A.locationId}`,
      { role: "cashier", currentRole: "waiter" },
    );
    expect(role.status).toBe(404);
    const invite = await a2Owner.post("/staff/invitations", {
      email: uniqueEmail("a"),
      role: "cashier",
      locationId: A.locationId,
    });
    expect(invite.status).toBe(404);
    // Adding A's waiter to A2 is refused too: that person does not work at any branch A2's owner manages.
    const add = await a2Owner.post(`/staff/members/${A.users.waiter.id}/memberships`, {
      locationId: A2.locationId,
      role: "waiter",
    });
    expect(add.status).toBe(404);
  });
});

// =====================================================================================================================
describe("invitations and activation", () => {
  it("a new employee activates through the one-time link and signs in with exactly the invited role", async () => {
    const email = uniqueEmail("cashier");
    const inv = await owner.post("/staff/invitations", {
      email,
      role: "cashier",
      locationId: A.locationId,
      displayName: "山田 花子",
    });
    expect(inv.status).toBe(201);
    expect(inv.headers["cache-control"]).toBe("no-store");
    expect(inv.body.activationUrl).toMatch(/\/invite#[A-Za-z0-9_-]{43}$/);
    const token = tokenOf(inv.body.activationUrl as string);

    const view = await lookup(token);
    expect(view.body).toMatchObject({ email, role: "cashier", accountExists: false });
    expect((await accept(token, STAFF_PASSWORD)).body).toMatchObject({ accountCreated: true });

    const cashier = await loginStaff(h.app, email, STAFF_PASSWORD);
    expect(cashier.me).toMatchObject({ role: "cashier", location: { id: A.locationId } });
    expect((await cashier.get("/floor/tables")).status).toBe(200);
    expect((await cashier.get("/staff/members")).status).toBe(403);

    // Listed as accepted; the stored invitation carries only a hash, never the token.
    const list = (await owner.get(`/staff/invitations?q=${encodeURIComponent(email)}`)).body;
    expect(list.invitations[0]).toMatchObject({ email, status: "accepted", issuedBy: "staff" });
    expect(JSON.stringify(list)).not.toContain(token);
    const row = await h.migratorDb
      .selectFrom("user_invitations")
      .select(["issued_by_kind", "issued_by_id"])
      .where("id", "=", inv.body.invitationId)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ issued_by_kind: "staff", issued_by_id: A.users.owner.id });
  });

  it("an existing account (owner of another restaurant) joins with its CURRENT password, which stays unchanged", async () => {
    const email = R2.users.owner.email;
    const before = await h.migratorDb
      .selectFrom("users")
      .select("password_hash")
      .where("email", "=", email)
      .executeTakeFirstOrThrow();
    const inv = await owner.post("/staff/invitations", {
      email,
      role: "waiter",
      locationId: A.locationId,
    });
    const token = tokenOf(inv.body.activationUrl as string);
    const view = await lookup(token);
    expect(view.body.accountExists).toBe(true);
    // Nothing about the person's other restaurant is revealed.
    const r2Name = await h.asTenant(R2.tenantId, (tx) =>
      tx
        .selectFrom("tenants")
        .select("name")
        .where("id", "=", R2.tenantId)
        .executeTakeFirstOrThrow(),
    );
    expect(JSON.stringify(view.body)).not.toContain(r2Name.name);

    // A wrong password is refused and the link stays usable.
    expect((await accept(token, "not-the-right-password-1")).status).toBe(401);
    const ok = await accept(token, TEST_PASSWORD);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.accountCreated).toBe(false);
    const after = await h.migratorDb
      .selectFrom("users")
      .select("password_hash")
      .where("email", "=", email)
      .executeTakeFirstOrThrow();
    expect(after.password_hash).toBe(before.password_hash);

    // Two restaurants now: the person must choose; each restaurant only sees its own membership.
    const choose = await rawLogin(email, TEST_PASSWORD);
    expect(choose.status).toBe(409);
    expect(choose.body.error.code).toBe("location_selection_required");
    const atA = await loginStaff(h.app, email, TEST_PASSWORD, { locationId: A.locationId });
    expect(atA.me.role).toBe("waiter");
    const atR2 = await loginStaff(h.app, email, TEST_PASSWORD, { locationId: R2.locationId });
    expect(atR2.me.role).toBe("owner");
    const r2Staff = (await atR2.get("/staff/members?pageSize=100")).body.members as {
      memberships: { locationId: string }[];
    }[];
    expect(r2Staff.flatMap((m) => m.memberships.map((x) => x.locationId))).not.toContain(
      A.locationId,
    );
  });

  it("issuing again supersedes the previous link; revoked and expired links fail neutrally", async () => {
    const email = uniqueEmail("kitchen");
    const first = await owner.post("/staff/invitations", {
      email,
      role: "kitchen",
      locationId: A.locationId,
    });
    const second = await owner.post("/staff/invitations", {
      email,
      role: "kitchen",
      locationId: A.locationId,
    });
    expect((await lookup(tokenOf(first.body.activationUrl as string))).status).toBe(404);
    expect((await lookup(tokenOf(second.body.activationUrl as string))).status).toBe(200);
    const open = (await owner.get(`/staff/invitations?status=pending&q=${email}`)).body;
    expect(open.total).toBe(1);

    // Reissue: a NEW link, same person/branch/role; the old link stops working.
    const re = await owner.post(`/staff/invitations/${second.body.invitationId}/reissue`);
    expect(re.status).toBe(201);
    expect(re.body).toMatchObject({ email, role: "kitchen" });
    expect((await lookup(tokenOf(second.body.activationUrl as string))).status).toBe(404);

    // Revoke.
    expect((await owner.del(`/staff/invitations/${re.body.invitationId}`)).status).toBe(204);
    const revoked = await lookup(tokenOf(re.body.activationUrl as string));
    expect(revoked.status).toBe(404);
    expect(revoked.body.error.code).toBe("link_invalid");

    // Expired.
    const late = await owner.post("/staff/invitations", {
      email,
      role: "kitchen",
      locationId: A.locationId,
    });
    await h.migratorDb
      .updateTable("user_invitations")
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where("id", "=", late.body.invitationId)
      .execute();
    const expired = await accept(tokenOf(late.body.activationUrl as string));
    expect(expired.status).toBe(404);
    expect(expired.body.error.code).toBe("link_invalid");
    expect((await owner.get(`/staff/invitations?status=expired&q=${email}`)).body.total).toBe(1);
  });

  it("concurrent redemption of one link creates exactly one membership", async () => {
    const email = uniqueEmail("race");
    const inv = await owner.post("/staff/invitations", {
      email,
      role: "waiter",
      locationId: A.locationId,
    });
    const token = tokenOf(inv.body.activationUrl as string);
    const results = await Promise.all([
      accept(token, "first-password-123456"),
      accept(token, "second-password-123456"),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
    const users = await h.migratorDb
      .selectFrom("users")
      .select("id")
      .where("email", "=", email)
      .execute();
    expect(users).toHaveLength(1);
  });

  it("the redeemer cannot change the role, branch or email of an invitation", async () => {
    const inv = await owner.post("/staff/invitations", {
      email: uniqueEmail("tamper"),
      role: "kitchen",
      locationId: A.locationId,
    });
    const token = tokenOf(inv.body.activationUrl as string);
    for (const extra of [
      { role: "owner" },
      { locationId: A2.locationId },
      { email: "x@example.test" },
    ]) {
      expect((await accept(token, STAFF_PASSWORD, extra)).status).toBe(400);
    }
    expect((await lookup(token)).body.role).toBe("kitchen");
  });

  it("an existing member of the branch cannot be invited again", async () => {
    const res = await owner.post("/staff/invitations", {
      email: A.users.waiter.email,
      role: "cashier",
      locationId: A.locationId,
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("already_member");
  });

  it("FORRES-issued owner invitations are listed but cannot be revoked or reissued by the restaurant", async () => {
    const id = randomUUID();
    await h.migratorDb
      .insertInto("user_invitations")
      .values({
        id,
        token_hash: Buffer.alloc(32, 7),
        tenant_id: A.tenantId,
        location_id: A.locationId,
        email: uniqueEmail("coowner"),
        role: "owner",
        issued_by_kind: "platform",
        issued_by_id: randomUUID(),
        expires_at: new Date(Date.now() + 3_600_000),
      })
      .execute();
    expect((await owner.del(`/staff/invitations/${id}`)).body.error.code).toBe(
      "staff_owner_protected",
    );
    expect((await owner.post(`/staff/invitations/${id}/reissue`)).body.error.code).toBe(
      "staff_owner_protected",
    );
  });
});

// =====================================================================================================================
describe("role changes and access: effects on sessions and sockets", () => {
  it("a role change applies on the very next request and drops the old role's sockets", async () => {
    const p = await hire(owner, "cashier", A.locationId);
    const staff = await loginStaff(h.app, p.email, STAFF_PASSWORD);
    expect((await staff.get("/auth/me")).body.permissions).toContain("checkout.perform");
    const s = socketFor(staff.cookie);
    await connected(s);
    const gone = disconnected(s);

    // Stale view of the role is refused (no silent overwrite).
    const stale = await owner.patch(`/staff/members/${p.userId}/memberships/${A.locationId}`, {
      role: "waiter",
      currentRole: "kitchen",
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("membership_changed");

    const res = await owner.patch(`/staff/members/${p.userId}/memberships/${A.locationId}`, {
      role: "kitchen",
      currentRole: "cashier",
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ changed: true, role: "kitchen" });
    await gone;

    // Same session, new permissions: checkout is gone, kitchen is there.
    const me = (await staff.get("/auth/me")).body as { role: string; permissions: string[] };
    expect(me.role).toBe("kitchen");
    expect(me.permissions).not.toContain("checkout.perform");
    expect(me.permissions).toContain("kitchen.view");
    expect((await staff.get("/floor/tables")).status).toBe(403);
    // The reconnecting socket is accepted with the new role.
    const again = socketFor(staff.cookie);
    await connected(again);
  });

  it("disabling a membership ends that person's access at once; re-enabling restores it; nothing is deleted", async () => {
    const p = await hire(owner, "cashier", A.locationId);
    const staff = await loginStaff(h.app, p.email, STAFF_PASSWORD);
    // Work done by the employee before deactivation.
    const session = await staff.post(`/tables/${A.tables[2]!.id}/sessions`, { guestCount: 2 });
    expect(session.status).toBe(201);
    const sessionId = session.body.session.id as string;
    const s = socketFor(staff.cookie);
    await connected(s);
    const gone = disconnected(s);

    const base = `/staff/members/${p.userId}/memberships/${A.locationId}`;
    expect((await owner.post(`${base}/disable`, {})).status).toBe(400); // reason required
    const off = await owner.post(`${base}/disable`, { reason: "退職のため" });
    expect(off.status).toBe(200);
    expect(off.body).toEqual({ changed: true, revokedSessions: 1 });
    await gone;
    expect((await staff.get("/floor/tables")).status).toBe(401);
    expect((await rawLogin(p.email)).status).toBe(403);
    // Idempotent.
    expect((await owner.post(`${base}/disable`, { reason: "again" })).body.changed).toBe(false);

    // History intact: the dining session the employee opened is still there; the membership still exists.
    expect((await owner.get(`/sessions/${sessionId}`)).status).toBe(200);
    const list = (await owner.get(`/staff/members?status=disabled&q=${p.email}`)).body;
    expect(list.members[0].memberships[0]).toMatchObject({
      status: "disabled",
      disabledReason: "退職のため",
    });

    expect((await owner.post(`${base}/enable`, { reason: "復職のため" })).status).toBe(200);
    const back = await loginStaff(h.app, p.email, STAFF_PASSWORD);
    expect((await back.get("/floor/tables")).status).toBe(200);
  });

  it("a person with two branches: each membership has its own role, and disabling one leaves the other", async () => {
    const p = await hire(owner, "cashier", A.locationId);
    const add = await owner.post(`/staff/members/${p.userId}/memberships`, {
      locationId: A2.locationId,
      role: "waiter",
    });
    expect(add.status).toBe(201);
    expect(
      (
        await owner.post(`/staff/members/${p.userId}/memberships`, {
          locationId: A2.locationId,
          role: "kitchen",
        })
      ).body.error.code,
    ).toBe("already_member");

    // Login now requires an explicit branch choice; the choices are the person's own two branches.
    const choose = await rawLogin(p.email);
    expect(choose.status).toBe(409);
    const choices = choose.body.error.details.locations as { locationId: string; role: string }[];
    expect(choices.map((c) => [c.locationId, c.role]).sort()).toEqual(
      [
        [A.locationId, "cashier"],
        [A2.locationId, "waiter"],
      ].sort(),
    );
    expect(choose.headers["set-cookie"]).toBeUndefined();

    const atA = await loginStaff(h.app, p.email, STAFF_PASSWORD, { locationId: A.locationId });
    const atA2 = await loginStaff(h.app, p.email, STAFF_PASSWORD, { locationId: A2.locationId });
    expect(atA.me.role).toBe("cashier");
    expect(atA2.me.role).toBe("waiter");
    expect((await atA2.get("/auth/me")).body.permissions).not.toContain("checkout.perform");

    await owner.post(`/staff/members/${p.userId}/memberships/${A.locationId}/disable`, {
      reason: "A店は退職",
    });
    expect((await atA.get("/floor/tables")).status).toBe(401);
    expect((await atA2.get("/floor/tables")).status).toBe(200);
    // One active branch left: login proceeds without a choice, to that branch.
    const only = await loginStaff(h.app, p.email, STAFF_PASSWORD);
    expect(only.me.location.id).toBe(A2.locationId);
  });

  it("disabling someone at restaurant 1 leaves their access to restaurant 2 untouched", async () => {
    const email = R2.users.owner.email; // joined A as a waiter above
    await owner.post(`/staff/members/${R2.users.owner.id}/memberships/${A.locationId}/disable`, {
      reason: "シフト終了",
    });
    const atR2 = await loginStaff(h.app, email, TEST_PASSWORD);
    expect(atR2.me).toMatchObject({ role: "owner", location: { id: R2.locationId } });
    expect((await rawLogin(email, TEST_PASSWORD, A.locationId)).status).toBe(403);
  });
});

// =====================================================================================================================
describe("password-reset links for staff", () => {
  it("a valid reset sets the new password, ends every session, and cannot be reused", async () => {
    const p = await hire(owner, "waiter", A.locationId);
    const staff = await loginStaff(h.app, p.email, STAFF_PASSWORD);
    const res = await owner.post(`/staff/members/${p.userId}/password-reset`);
    expect(res.status).toBe(201);
    expect(res.headers["cache-control"]).toBe("no-store");
    const token = tokenOf(res.body.resetUrl as string);
    expect(res.body.resetUrl).toMatch(/\/reset-password#/);

    const done = await pub("/password-reset/complete", {
      token,
      password: "brand-new-password-99",
    });
    expect(done.status).toBe(204);
    expect((await staff.get("/floor/tables")).status).toBe(401);
    expect((await rawLogin(p.email, "brand-new-password-99")).status).toBe(200);
    expect((await rawLogin(p.email, STAFF_PASSWORD)).status).toBe(401);
    expect(
      (await pub("/password-reset/complete", { token, password: "another-password-999" })).status,
    ).toBe(404);
  });

  it("an expired reset link fails neutrally", async () => {
    const p = await hire(owner, "kitchen", A.locationId);
    const res = await owner.post(`/staff/members/${p.userId}/password-reset`);
    await h.migratorDb
      .updateTable("password_reset_tokens")
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where("user_id", "=", p.userId)
      .execute();
    const r = await pub("/password-reset/lookup", { token: tokenOf(res.body.resetUrl as string) });
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe("link_invalid");
  });

  it("a restaurant cannot reset the GLOBAL password of someone who also works elsewhere", async () => {
    // R2's owner works at A (as a waiter) and owns R2: A must not be able to take over that account.
    await owner.post(`/staff/members/${R2.users.owner.id}/memberships/${A.locationId}/enable`, {
      reason: "復帰のため",
    });
    const res = await owner.post(`/staff/members/${R2.users.owner.id}/password-reset`);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("staff_reset_not_allowed");
    // The refusal does not reveal where else the person works.
    expect(JSON.stringify(res.body)).not.toContain(R2.tenantId);
    const detail = (await owner.get(`/staff/members/${R2.users.owner.id}`)).body;
    expect(detail.passwordReset).toBe("other_workplaces");
    expect(JSON.stringify(detail)).not.toContain(R2.locationId);
    const open = await h.migratorDb
      .selectFrom("password_reset_tokens")
      .select("id")
      .where("user_id", "=", R2.users.owner.id)
      .execute();
    expect(open).toHaveLength(0);
  });

  it("a person who works at a branch the owner does NOT manage cannot be reset by that owner", async () => {
    // A2's cashier also works at A (added by A's owner); A2's own owner manages A2 only.
    await owner.post(`/staff/members/${A2.users.cashier.id}/memberships`, {
      locationId: A.locationId,
      role: "cashier",
    });
    const res = await a2Owner.post(`/staff/members/${A2.users.cashier.id}/password-reset`);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("staff_reset_not_allowed");
    // A's owner manages both of that person's branches.
    expect((await owner.post(`/staff/members/${A2.users.cashier.id}/password-reset`)).status).toBe(
      201,
    );
  });
});

// =====================================================================================================================
describe("audit trail and search", () => {
  it("records every staff action with actor, branch and before/after, and never a token", async () => {
    const audit = await auditActions(A.tenantId);
    const actions = new Set(audit.map((e) => e.action));
    for (const a of [
      "staff.invitation.issued",
      "staff.invitation.revoked",
      "invitation.accepted",
      "staff.role.changed",
      "staff.membership.added",
      "staff.membership.disabled",
      "staff.membership.enabled",
      "staff.password_reset.issued",
      "staff.access_denied",
    ])
      expect(actions, a).toContain(a);
    const roleChange = audit.find((e) => e.action === "staff.role.changed");
    expect(roleChange?.metadata).toMatchObject({
      locationId: A.locationId,
      before: { role: "cashier" },
      after: { role: "kitchen" },
    });
    const text = JSON.stringify(audit);
    expect(text).not.toMatch(/\/invite#|\/reset-password#|password_hash/);
  });

  it("filters and paginates on the server", async () => {
    const page1 = (await owner.get(`/staff/members?locationId=${A.locationId}&pageSize=2&page=1`))
      .body;
    const page2 = (await owner.get(`/staff/members?locationId=${A.locationId}&pageSize=2&page=2`))
      .body;
    expect(page1.members).toHaveLength(2);
    expect(page1.total).toBe(page2.total);
    expect(page1.members[0].userId).not.toBe(page2.members[0].userId);
    const kitchens = (await owner.get(`/staff/members?role=kitchen&locationId=${A.locationId}`))
      .body.members as { memberships: { role: string; locationId: string }[] }[];
    expect(kitchens.length).toBeGreaterThan(0);
    for (const k of kitchens)
      expect(k.memberships.some((m) => m.role === "kitchen" && m.locationId === A.locationId)).toBe(
        true,
      );
    const search = (await owner.get(`/staff/members?q=${encodeURIComponent("%")}`)).body;
    expect(search.total).toBe(0); // LIKE wildcards are escaped
  });
});

// =====================================================================================================================
describe("branch selection at login", () => {
  it("a wrong password never reveals the branch list", async () => {
    const res = await rawLogin(A.users.owner.email, "wrong-password-123456");
    expect(res.status).toBe(401);
    expect(JSON.stringify(res.body)).not.toContain(A2.locationId);
  });

  it("a multi-branch owner chooses; the session is bound to the chosen branch", async () => {
    const res = await rawLogin(A.users.owner.email, TEST_PASSWORD);
    expect(res.status).toBe(409);
    const names = (res.body.error.details.locations as { locationName: string }[]).map(
      (l) => l.locationName,
    );
    expect(names).toHaveLength(2);
    const atA2 = await loginStaff(h.app, A.users.owner.email, TEST_PASSWORD, {
      locationId: A2.locationId,
    });
    expect(atA2.me.location.id).toBe(A2.locationId);
    // A's session data is not reachable from the A2 session.
    const aSession = await owner.post(`/tables/${A.tables[5]!.id}/sessions`, { guestCount: 1 });
    expect((await atA2.get(`/sessions/${aSession.body.session.id as string}`)).status).toBe(404);
  });
});
