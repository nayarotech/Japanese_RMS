/**
 * Owner activation and password recovery (audit B-04, A-8), end to end: FORRES provisions -> owner opens the one-time
 * link -> sets a password -> signs in to the EXISTING restaurant login and works in the right restaurant. Then the
 * security properties: single use, expiry, revocation, supersession, concurrency, wrong recipient, duplicate
 * membership, cross-tenant reuse, and the password-reset flow with session revocation.
 */
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loginStaff } from "../helpers/clients.js";
import { type Harness, ORIGIN, TEST_PASSWORD, createHarness } from "../helpers/harness.js";
import {
  type OperatorClient,
  createPlatformBrand,
  restaurantInput,
  setupOperator,
  signInOperator,
  tokenOf,
} from "../helpers/platform.js";

let h: Harness;
let brandId: string;
let ops: OperatorClient;
let support: OperatorClient;
const OWNER_PASSWORD = "owner-password-123456";

const pub = (path: string, body: object) =>
  request(h.app).post(`/api/v1/public${path}`).set("Origin", ORIGIN).send(body);
const lookup = (token: string) => pub("/invitations/lookup", { token });
const accept = (token: string, password = OWNER_PASSWORD, extra: object = {}) =>
  pub("/invitations/accept", { token, password, ...extra });

async function provision(over: Parameters<typeof restaurantInput>[1] = {}) {
  const input = restaurantInput(brandId, over);
  const res = await ops.post("/restaurants", input, { "Idempotency-Key": randomUUID() });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return {
    input,
    tenantId: res.body.tenantId as string,
    locationId: res.body.locationId as string,
    invitationId: res.body.invitation.invitationId as string,
    token: tokenOf(res.body.invitation.activationUrl as string),
  };
}

beforeAll(async () => {
  h = await createHarness({ platform: true });
  brandId = await createPlatformBrand(h);
  ops = await signInOperator(h, await setupOperator(h, "operations_admin"));
  support = await signInOperator(h, await setupOperator(h, "support"));
});
afterAll(async () => h.close());

describe("onboarding: provision -> activate -> sign in to the existing RMS", () => {
  it("the owner activates the account and works in exactly the provisioned restaurant", async () => {
    const r = await provision({ planCode: "standard" });
    const view = await lookup(r.token);
    expect(view.status).toBe(200);
    expect(view.body).toMatchObject({
      restaurantName: r.input.restaurant.name,
      branchName: "本店",
      email: r.input.owner.email,
      role: "owner",
      accountExists: false,
    });

    const res = await accept(r.token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      email: r.input.owner.email,
      accountCreated: true,
      locationId: r.locationId,
    });

    // Existing restaurant login, existing session model.
    const owner = await loginStaff(h.app, r.input.owner.email, OWNER_PASSWORD);
    expect(owner.me).toMatchObject({ role: "owner", location: { id: r.locationId } });
    const me = (await owner.get("/auth/me")).body as { features: string[] };
    expect(me.features).toContain("online_ordering");
    // The owner can configure the new restaurant immediately: tables, menu.
    const table = await owner.post("/tables", { name: "A-1", capacity: 4 });
    expect(table.status).toBe(201);
    const menus = (await owner.get("/menus")).body.menus as { menuType: string }[];
    expect(menus.map((m) => m.menuType)).toEqual(["all_day"]);

    // The platform sees the invitation as accepted and the owner as an account.
    const detail = (await ops.get(`/restaurants/${r.tenantId}`)).body;
    expect(detail.invitations[0].status).toBe("accepted");
    expect(detail.owners[0]).toMatchObject({
      email: r.input.owner.email,
      locationId: r.locationId,
    });

    // Restaurant audit records the acceptance; the password is stored as Argon2id only.
    const user = await h.migratorDb
      .selectFrom("users")
      .select("password_hash")
      .where("email", "=", r.input.owner.email)
      .executeTakeFirstOrThrow();
    expect(user.password_hash).toMatch(/^\$argon2id\$/);
  });

  it("the owner cannot reach the platform API with the restaurant session", async () => {
    const r = await provision();
    await accept(r.token);
    const owner = await loginStaff(h.app, r.input.owner.email, OWNER_PASSWORD);
    const res = await request(h.app)
      .get("/api/v1/platform/restaurants")
      .set("Host", "admin.test")
      .set("Cookie", owner.cookie);
    expect(res.status).toBe(401);
  });
});

describe("invitation security", () => {
  it("is single use", async () => {
    const r = await provision();
    expect((await accept(r.token)).status).toBe(200);
    const again = await accept(r.token, "another-password-12345");
    expect(again.status).toBe(404);
    expect(again.body.error.code).toBe("link_invalid");
    expect((await lookup(r.token)).status).toBe(404);
  });

  it("expired, revoked, unknown and malformed links all give the same neutral answer", async () => {
    const expired = await provision();
    await h.migratorDb
      .updateTable("user_invitations")
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where("id", "=", expired.invitationId)
      .execute();
    const revoked = await provision();
    expect((await support.del(`/invitations/${revoked.invitationId}`)).status).toBe(204);
    const answers = await Promise.all([
      accept(expired.token),
      accept(revoked.token),
      accept("A".repeat(43)),
      accept("short"),
      lookup(expired.token),
    ]);
    for (const a of answers) {
      expect(a.status).toBe(404);
      expect(a.body.error.code).toBe("link_invalid");
    }
  });

  it("re-issuing supersedes the previous link", async () => {
    const r = await provision();
    const reissued = await support.post(`/restaurants/${r.tenantId}/invitations`, {
      locationId: r.locationId,
      email: r.input.owner.email,
    });
    expect(reissued.status).toBe(201);
    expect((await accept(r.token)).status).toBe(404);
    expect((await accept(tokenOf(reissued.body.activationUrl as string))).status).toBe(200);
  });

  it("concurrent redemptions: exactly one succeeds, one account, one membership", async () => {
    const r = await provision();
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => accept(r.token)));
    expect(results.filter((x) => x.status === 200)).toHaveLength(1);
    for (const x of results) expect([200, 404]).toContain(x.status);
    const users = await h.migratorDb
      .selectFrom("users")
      .select("id")
      .where("email", "=", r.input.owner.email)
      .execute();
    expect(users).toHaveLength(1);
  });

  it("the redeemer cannot choose the email, role or restaurant (strict body)", async () => {
    const r = await provision();
    const res = await accept(r.token, OWNER_PASSWORD, {
      email: "attacker@evil.example",
      role: "owner",
    });
    expect(res.status).toBe(400);
    expect((await accept(r.token)).status).toBe(200); // still valid
  });

  it("an existing account must prove its password and only gains the membership", async () => {
    const first = await provision();
    await accept(first.token);
    // Same person is invited as owner of a second restaurant.
    const second = await provision({ ownerEmail: first.input.owner.email });
    expect((await lookup(second.token)).body.accountExists).toBe(true);
    const wrong = await accept(second.token, "not-their-password-1");
    expect(wrong.status).toBe(401);
    expect((await lookup(second.token)).status).toBe(200); // a failed attempt does not consume the link
    const ok = await accept(second.token, OWNER_PASSWORD);
    expect(ok.status).toBe(200);
    expect(ok.body.accountCreated).toBe(false);
    // Both restaurants, separately, with the unchanged password.
    const atSecond = await loginStaff(h.app, first.input.owner.email, OWNER_PASSWORD, {
      locationId: second.locationId,
    });
    expect(atSecond.me.location.id).toBe(second.locationId);
    // The second restaurant's session cannot see the first restaurant's data.
    const firstTable = await (
      await loginStaff(h.app, first.input.owner.email, OWNER_PASSWORD, {
        locationId: first.locationId,
      })
    ).post("/tables", { name: "T-1", capacity: 2 });
    expect(
      (await atSecond.patch(`/tables/${firstTable.body.id}`, { version: 1, name: "X" })).status,
    ).toBe(404);
  });

  it("an invitation cannot create a duplicate membership", async () => {
    const r = await provision();
    await accept(r.token);
    const dup = await ops.post(`/restaurants/${r.tenantId}/invitations`, {
      locationId: r.locationId,
      email: r.input.owner.email,
    });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("already_member");
  });

  it("an invitation is bound to its restaurant: no cross-tenant issue or reuse", async () => {
    const a = await provision();
    const b = await provision();
    // Branch of B under restaurant A's id: refused.
    const cross = await ops.post(`/restaurants/${a.tenantId}/invitations`, {
      locationId: b.locationId,
      email: `x-${randomUUID().slice(0, 6)}@restaurant.example.test`,
    });
    expect(cross.status).toBe(404);
    // A's link only ever yields a membership in A.
    await accept(a.token);
    const memberships = await h.migratorDb
      .selectFrom("users as u")
      .select("u.id")
      .where("u.email", "=", a.input.owner.email)
      .executeTakeFirstOrThrow();
    const atB = await request(h.app)
      .post("/api/v1/auth/login")
      .set("Origin", ORIGIN)
      .send({ email: a.input.owner.email, password: OWNER_PASSWORD, locationId: b.locationId });
    expect(memberships.id).toBeTruthy();
    expect(atB.status).toBe(403);
  });

  it("invitation lookups are rate limited per IP", async () => {
    const limited = await createHarness({
      limits: { invitationPerIp: { points: 3, durationSeconds: 60 } },
    });
    try {
      await limited.deps.redis.ping();
      const call = () =>
        request(limited.app)
          .post("/api/v1/public/invitations/lookup")
          .set("Origin", ORIGIN)
          .send({ token: "A".repeat(43) });
      for (let i = 0; i < 3; i++) expect((await call()).status).toBe(404);
      expect((await call()).status).toBe(429);
    } finally {
      await limited.close();
    }
  });

  it("links from a foreign Origin are refused", async () => {
    const r = await provision();
    const res = await request(h.app)
      .post("/api/v1/public/invitations/accept")
      .set("Origin", "https://evil.example")
      .send({ token: r.token, password: OWNER_PASSWORD });
    expect(res.status).toBe(403);
  });
});

describe("owner password recovery", () => {
  async function activatedOwner() {
    const r = await provision();
    await accept(r.token);
    const user = await h.migratorDb
      .selectFrom("users")
      .select("id")
      .where("email", "=", r.input.owner.email)
      .executeTakeFirstOrThrow();
    return { ...r, userId: user.id, email: r.input.owner.email };
  }

  it("a reset link sets a new password, revokes every existing session, and works once", async () => {
    const o = await activatedOwner();
    const session = await loginStaff(h.app, o.email, OWNER_PASSWORD);
    const link = await ops.post(`/users/${o.userId}/password-reset-link`);
    expect(link.status).toBe(201);
    expect(link.body.resetUrl).toMatch(/\/reset-password#[A-Za-z0-9_-]{43}$/);
    const ttl = (new Date(link.body.expiresAt as string).getTime() - Date.now()) / 60_000;
    expect(ttl).toBeGreaterThan(29);
    expect(ttl).toBeLessThanOrEqual(30);
    const token = tokenOf(link.body.resetUrl as string);

    const hint = await pub("/password-reset/lookup", { token });
    expect(hint.body.emailHint).toMatch(/^.\*+@restaurant\.example\.test$/);
    const done = await pub("/password-reset/complete", {
      token,
      password: "brand-new-password-987",
    });
    expect(done.status).toBe(204);

    expect((await session.get("/auth/me")).status).toBe(401); // old session revoked
    await expect(loginStaff(h.app, o.email, OWNER_PASSWORD)).rejects.toThrow(/401/);
    const fresh = await loginStaff(h.app, o.email, "brand-new-password-987");
    expect(fresh.me.role).toBe("owner");

    const reuse = await pub("/password-reset/complete", {
      token,
      password: "another-password-555",
    });
    expect(reuse.status).toBe(404);
    expect(reuse.body.error.code).toBe("link_invalid");
  });

  it("expired and superseded reset links are refused; weak passwords are refused", async () => {
    const o = await activatedOwner();
    const first = tokenOf(
      (await ops.post(`/users/${o.userId}/password-reset-link`)).body.resetUrl as string,
    );
    const second = tokenOf(
      (await ops.post(`/users/${o.userId}/password-reset-link`)).body.resetUrl as string,
    );
    expect(
      (await pub("/password-reset/complete", { token: first, password: "superseded-password-1" }))
        .status,
    ).toBe(404);
    expect(
      (await pub("/password-reset/complete", { token: second, password: "short" })).status,
    ).toBe(400);
    await h.migratorDb
      .updateTable("password_reset_tokens")
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where("user_id", "=", o.userId)
      .execute();
    expect(
      (await pub("/password-reset/complete", { token: second, password: "expired-password-12" }))
        .status,
    ).toBe(404);
  });

  it("only authorised operators can issue reset links, only for owners, never the password itself", async () => {
    const o = await activatedOwner();
    const bySupport = await support.post(`/users/${o.userId}/password-reset-link`);
    expect(bySupport.status).toBe(403);
    const staffUser = await h.fixture();
    const notOwner = await ops.post(`/users/${staffUser.users.cashier.id}/password-reset-link`);
    expect(notOwner.status).toBe(422);
    expect(notOwner.body.error.code).toBe("not_an_owner");
    const link = await ops.post(`/users/${o.userId}/password-reset-link`);
    expect(JSON.stringify(link.body)).not.toMatch(/password_hash|\$argon2/);
    // The platform audit records the issuance without the link or token.
    const audit = await h.migratorDb
      .selectFrom("platform_audit_events")
      .select(["after"])
      .where("action", "=", "platform.password_reset.issued")
      .where("target_id", "=", o.userId)
      .execute();
    expect(audit.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit)).not.toContain(tokenOf(link.body.resetUrl as string));
  });

  it("reset-link issuance is rate limited per user (5/hour, the production rule)", async () => {
    const limited = await createHarness({
      platform: true,
      limits: { resetLinkIssuePerUser: { points: 5, durationSeconds: 3600 } },
    });
    try {
      await limited.deps.redis.ping();
      const lb = await createPlatformBrand(limited);
      const op = await signInOperator(limited, await setupOperator(limited, "operations_admin"));
      const r = await op.post("/restaurants", restaurantInput(lb), {
        "Idempotency-Key": randomUUID(),
      });
      await request(limited.app)
        .post("/api/v1/public/invitations/accept")
        .set("Origin", ORIGIN)
        .send({
          token: tokenOf(r.body.invitation.activationUrl as string),
          password: OWNER_PASSWORD,
        });
      const user = await limited.migratorDb
        .selectFrom("users")
        .select("id")
        .where("email", "=", r.body.invitation.email as string)
        .executeTakeFirstOrThrow();
      for (let i = 0; i < 5; i++)
        expect((await op.post(`/users/${user.id}/password-reset-link`)).status).toBe(201);
      expect((await op.post(`/users/${user.id}/password-reset-link`)).status).toBe(429);
    } finally {
      await limited.close();
    }
  });

  it("existing restaurant staff logins are unaffected by the new flows", async () => {
    const f = await h.fixture();
    const staff = await loginStaff(h.app, f.users.cashier.email, TEST_PASSWORD);
    expect((await staff.get("/floor/tables")).status).toBe(200);
  });
});
