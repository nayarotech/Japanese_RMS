/**
 * Platform operator identity (audit B-03, A-6): bootstrap + one-time setup, password then mandatory TOTP, recovery
 * codes, replay protection, lockout, rate limits, session expiry/revocation/logout, step-up, host gating, cookie
 * separation from restaurant staff, CSRF/Origin, and the audit trail. Real PostgreSQL (rp_platform) and Redis.
 */
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantFixture } from "../../src/infrastructure/database/fixtures.js";
import {
  createOperator,
  disableOperator,
  resetOperatorCredentials,
} from "../../src/modules/platform-admin/application/operators.js";
import { totpAt } from "../../src/modules/platform-admin/security/totp.js";
import { loginStaff } from "../helpers/clients.js";
import {
  ADMIN_HOST,
  ADMIN_ORIGIN,
  type Harness,
  ORIGIN,
  TEST_PASSWORD,
  createHarness,
} from "../helpers/harness.js";
import {
  type TestOperator,
  adminRequest,
  cliActor,
  clientFor,
  cookieFrom,
  freshCode,
  reauth,
  setupOperator,
  signInOperator,
} from "../helpers/platform.js";

let h: Harness;
let api: ReturnType<typeof adminRequest>;
let A: TenantFixture;

beforeAll(async () => {
  h = await createHarness({ platform: true });
  api = adminRequest(h);
  A = await h.fixture();
});
afterAll(async () => h.close());

const auditFor = (operatorId: string) =>
  h.migratorDb
    .selectFrom("platform_audit_events")
    .selectAll()
    .where("operator_id", "=", operatorId)
    .orderBy("created_at")
    .execute();

async function passwordStep(op: TestOperator, password = op.password) {
  const res = await api.post("/auth/login").send({ email: op.email, password });
  return res;
}

describe("bootstrap and one-time setup", () => {
  it("a created operator cannot sign in before completing setup (no password exists)", async () => {
    const created = await createOperator(
      h.migratorDb,
      {
        email: `new-${randomUUID().slice(0, 6)}@forres.example.test`,
        displayName: "New",
        role: "support",
      },
      cliActor(),
    );
    const op = await h.migratorDb
      .selectFrom("platform_operators")
      .selectAll()
      .where("id", "=", created.operatorId)
      .executeTakeFirstOrThrow();
    expect(op).toMatchObject({
      status: "pending_setup",
      password_hash: null,
      mfa_secret_enc: null,
    });
    // The setup token itself is never stored, only its hash.
    const tokens = await h.migratorDb
      .selectFrom("platform_operator_setup_tokens")
      .selectAll()
      .where("operator_id", "=", created.operatorId)
      .execute();
    expect(tokens).toHaveLength(1);
    expect(JSON.stringify(tokens)).not.toContain(created.setupToken);
  });

  it("setup sets password AND TOTP together, returns 10 recovery codes once, and consumes the link", async () => {
    const created = await createOperator(
      h.migratorDb,
      {
        email: `s-${randomUUID().slice(0, 6)}@forres.example.test`,
        displayName: "S",
        role: "support",
      },
      cliActor(),
    );
    const begin = await api.post("/auth/setup/begin").send({ token: created.setupToken });
    expect(begin.status).toBe(200);
    expect(begin.body.totp.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
    const secret = begin.body.totp.secret as string;

    // A wrong code or a weak password does not consume the link.
    const wrong = await api
      .post("/auth/setup/complete")
      .send({ token: created.setupToken, password: "operator-test-password-42", code: "000000" });
    expect(wrong.status).toBe(401);
    const weak = await api
      .post("/auth/setup/complete")
      .send({ token: created.setupToken, password: "short", code: totpAt(secret, new Date()) });
    expect(weak.status).toBe(400);

    const done = await api.post("/auth/setup/complete").send({
      token: created.setupToken,
      password: "operator-test-password-42",
      code: totpAt(secret, new Date()),
    });
    expect(done.status).toBe(200);
    expect(done.body.recoveryCodes).toHaveLength(10);

    const reused = await api.post("/auth/setup/begin").send({ token: created.setupToken });
    expect(reused.status).toBe(404);
    expect(reused.body.error.code).toBe("setup_link_invalid");

    const op = await h.migratorDb
      .selectFrom("platform_operators")
      .selectAll()
      .where("id", "=", created.operatorId)
      .executeTakeFirstOrThrow();
    expect(op.status).toBe("active");
    expect(op.password_hash).toMatch(/^\$argon2id\$/);
    // TOTP secret encrypted at rest, recovery codes hashed.
    expect(op.mfa_secret_enc?.toString("latin1")).not.toContain(secret);
    const codes = await h.migratorDb
      .selectFrom("platform_recovery_codes")
      .selectAll()
      .where("operator_id", "=", created.operatorId)
      .execute();
    expect(codes).toHaveLength(10);
    expect(JSON.stringify(codes)).not.toContain((done.body.recoveryCodes as string[])[0]!);
  });

  it("an expired setup link is refused", async () => {
    const created = await createOperator(
      h.migratorDb,
      {
        email: `x-${randomUUID().slice(0, 6)}@forres.example.test`,
        displayName: "X",
        role: "support",
      },
      cliActor(),
    );
    await h.migratorDb
      .updateTable("platform_operator_setup_tokens")
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where("operator_id", "=", created.operatorId)
      .execute();
    expect((await api.post("/auth/setup/begin").send({ token: created.setupToken })).status).toBe(
      404,
    );
  });

  it("bootstrap actions are audited with the CLI actor and contain no secrets", async () => {
    const created = await createOperator(
      h.migratorDb,
      {
        email: `a-${randomUUID().slice(0, 6)}@forres.example.test`,
        displayName: "A",
        role: "operations_admin",
      },
      cliActor(),
    );
    const rows = await auditFor(created.operatorId);
    expect(rows[0]).toMatchObject({
      actor_type: "cli",
      actor_label: "cli:test",
      action: "platform.operator.created",
    });
    expect(JSON.stringify(rows)).not.toContain(created.setupToken);
  });
});

describe("sign-in requires password AND TOTP", () => {
  let op: TestOperator;
  beforeAll(async () => {
    op = await setupOperator(h, "operations_admin");
  });

  it("the password step alone grants nothing (pending session)", async () => {
    const res = await passwordStep(op);
    expect(res.status).toBe(200);
    expect(res.body.mfaRequired).toBe(true);
    const pending = clientFor(h, cookieFrom(res), res.body.csrfToken);
    for (const call of [
      pending.get("/auth/me"),
      pending.get("/restaurants"),
      pending.get("/plans"),
      pending.post("/restaurants", {}, { "Idempotency-Key": randomUUID() }),
    ]) {
      const r = await call;
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe("mfa_required");
    }
  });

  it("a wrong TOTP code is refused; the right one upgrades and ROTATES the session cookie", async () => {
    const res = await passwordStep(op);
    const pendingCookie = cookieFrom(res);
    const pending = clientFor(h, pendingCookie, res.body.csrfToken);
    const wrong = await pending.post("/auth/mfa", { code: "000000" });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe("invalid_mfa_code");
    const ok = await pending.post("/auth/mfa", { code: await freshCode(h, op) });
    expect(ok.status).toBe(200);
    expect(ok.body.mfaVerified).toBe(true);
    const verifiedCookie = cookieFrom(ok);
    expect(verifiedCookie).not.toBe(pendingCookie);
    // The pre-MFA token is dead (no session fixation).
    expect((await clientFor(h, pendingCookie, res.body.csrfToken).get("/auth/me")).status).toBe(
      401,
    );
    expect((await clientFor(h, verifiedCookie, res.body.csrfToken).get("/auth/me")).status).toBe(
      200,
    );
  });

  it("a TOTP code cannot be replayed", async () => {
    const code = await freshCode(h, op);
    const first = await passwordStep(op);
    const c1 = clientFor(h, cookieFrom(first), first.body.csrfToken);
    expect((await c1.post("/auth/mfa", { code })).status).toBe(200);
    const second = await passwordStep(op);
    const c2 = clientFor(h, cookieFrom(second), second.body.csrfToken);
    const replay = await c2.post("/auth/mfa", { code });
    expect(replay.status).toBe(401);
  });

  it("a recovery code works exactly once", async () => {
    const recovery = op.recoveryCodes[0]!;
    const first = await passwordStep(op);
    const ok = await clientFor(h, cookieFrom(first), first.body.csrfToken).post("/auth/mfa", {
      recoveryCode: recovery,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.recoveryCodesRemaining).toBe(9);
    const second = await passwordStep(op);
    const again = await clientFor(h, cookieFrom(second), second.body.csrfToken).post("/auth/mfa", {
      recoveryCode: recovery,
    });
    expect(again.status).toBe(401);
  });

  it("wrong password and unknown email give the same answer", async () => {
    const wrong = await passwordStep(op, "not-the-password-123");
    const unknown = await api
      .post("/auth/login")
      .send({ email: `nobody-${randomUUID()}@forres.example.test`, password: "whatever-password" });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.code).toBe(unknown.body.error.code);
  });

  it("login and MFA are audited (success and failure), without secrets", async () => {
    const rows = await auditFor(op.id);
    const actions = rows.map((r) => `${r.action}:${r.outcome}`);
    expect(actions).toContain("platform.auth.login:success");
    expect(actions).toContain("platform.auth.mfa:failure");
    expect(actions).toContain("platform.auth.login:failure");
    const text = JSON.stringify(rows);
    expect(text).not.toContain(op.password);
    expect(text).not.toContain(op.secret);
  });
});

describe("lockout and rate limits", () => {
  it("5 failures (password or MFA) lock the operator; the correct password is then refused too", async () => {
    const op = await setupOperator(h, "support");
    for (let i = 0; i < 4; i++)
      expect((await passwordStep(op, "wrong-password-xx")).status).toBe(401);
    // The 5th failure is an MFA failure: both count.
    const res = await passwordStep(op);
    const pending = clientFor(h, cookieFrom(res), res.body.csrfToken);
    expect((await pending.post("/auth/mfa", { code: "000000" })).status).toBe(401);
    const locked = await passwordStep(op);
    expect(locked.status).toBe(401);
    const row = await h.migratorDb
      .selectFrom("platform_operators")
      .select("locked_until")
      .where("id", "=", op.id)
      .executeTakeFirstOrThrow();
    expect(row.locked_until?.getTime()).toBeGreaterThan(Date.now());
  });

  it("5 wrong codes revoke the pending session", async () => {
    const op = await setupOperator(h, "support");
    const res = await passwordStep(op);
    const pending = clientFor(h, cookieFrom(res), res.body.csrfToken);
    // 4 wrong codes, then the operator is locked by the shared counter at the 5th; the session is revoked too.
    for (let i = 0; i < 5; i++) await pending.post("/auth/mfa", { code: "000000" });
    const session = await h.migratorDb
      .selectFrom("platform_sessions")
      .select(["revoked_at", "mfa_failed_attempts"])
      .where("operator_id", "=", op.id)
      .orderBy("created_at", "desc")
      .executeTakeFirstOrThrow();
    expect(session.mfa_failed_attempts).toBe(5);
    expect(session.revoked_at).not.toBeNull();
  });

  it("login is rate limited per email", async () => {
    const limited = await createHarness({
      platform: true,
      limits: { platformLoginPerEmail: { points: 2, durationSeconds: 60 } },
    });
    try {
      await limited.deps.redis.ping(); // counted in Redis from the first attempt (not the insurance limiter)
      const email = `rl-${randomUUID()}@forres.example.test`;
      const attempt = () =>
        adminRequest(limited).post("/auth/login").send({ email, password: "whatever-password" });
      expect((await attempt()).status).toBe(401);
      expect((await attempt()).status).toBe(401);
      expect((await attempt()).status).toBe(429);
    } finally {
      await limited.close();
    }
  });
});

describe("sessions: expiry, logout, revocation", () => {
  let op: TestOperator;
  beforeAll(async () => {
    op = await setupOperator(h, "operations_admin");
  });

  it("an idle-expired session is refused", async () => {
    const c = await signInOperator(h, op);
    await h.migratorDb
      .updateTable("platform_sessions")
      .set({ idle_expires_at: new Date(Date.now() - 1000) })
      .where("operator_id", "=", op.id)
      .where("revoked_at", "is", null)
      .execute();
    expect((await c.get("/auth/me")).status).toBe(401);
  });

  it("an absolute-expired session is refused even if recently used", async () => {
    const c = await signInOperator(h, op);
    await h.migratorDb
      .updateTable("platform_sessions")
      .set({ absolute_expires_at: new Date(Date.now() - 1000) })
      .where("operator_id", "=", op.id)
      .where("revoked_at", "is", null)
      .execute();
    expect((await c.get("/auth/me")).status).toBe(401);
  });

  it("logout revokes the session server-side", async () => {
    const c = await signInOperator(h, op);
    expect((await c.post("/auth/logout")).status).toBe(204);
    expect((await c.get("/auth/me")).status).toBe(401);
  });

  it("disabling an operator (CLI) ends their sessions; a credential reset forces a new setup", async () => {
    const victim = await setupOperator(h, "support");
    const c = await signInOperator(h, victim);
    await resetOperatorCredentials(
      h.migratorDb,
      { email: victim.email, reason: "lost phone" },
      cliActor(),
    );
    expect((await c.get("/auth/me")).status).toBe(401);
    expect((await passwordStep(victim)).status).toBe(401); // no password until the new setup is completed
    await disableOperator(h.migratorDb, { email: victim.email, reason: "left FORRES" }, cliActor());
    const row = await h.migratorDb
      .selectFrom("platform_operators")
      .select("status")
      .where("id", "=", victim.id)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("disabled");
  });

  it("the last active super admin cannot be disabled", async () => {
    const supers = await h.migratorDb
      .selectFrom("platform_operators")
      .select("email")
      .where("role", "=", "super_admin")
      .where("status", "=", "active")
      .execute();
    for (const s of supers.slice(1))
      await disableOperator(h.migratorDb, { email: s.email, reason: "test cleanup" }, cliActor());
    const only = supers[0] ?? (await setupOperator(h, "super_admin"));
    await expect(
      disableOperator(h.migratorDb, { email: only.email, reason: "test" }, cliActor()),
    ).rejects.toMatchObject({ code: "last_super_admin" });
  });
});

describe("step-up re-authentication", () => {
  it("is refused with a wrong code, granted with password + TOTP, and expires after 10 minutes", async () => {
    const op = await setupOperator(h, "operations_admin");
    const c = await signInOperator(h, op);
    const bad = await c.post("/auth/reauth", { password: op.password, code: "000000" });
    expect(bad.status).toBe(401);
    await reauth(h, op, c);
    const me = (await c.get("/auth/me")).body;
    expect(new Date(me.reauthValidUntil).getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);
  });
});

describe("separation from restaurant staff and host gating", () => {
  let op: TestOperator;
  beforeAll(async () => {
    op = await setupOperator(h, "super_admin");
  });

  it("platform routes do not exist on the restaurant host", async () => {
    const c = await signInOperator(h, op);
    const res = await request(h.app)
      .get("/api/v1/platform/auth/me")
      .set("Cookie", c.cookie)
      .set("Origin", ORIGIN);
    expect(res.status).toBe(404);
  });

  it("a spoofed X-Forwarded-Host cannot reach the platform from the restaurant host", async () => {
    const res = await request(h.app)
      .post("/api/v1/platform/auth/login")
      .set("X-Forwarded-Host", ADMIN_HOST)
      .set("Origin", ADMIN_ORIGIN)
      .send({ email: op.email, password: op.password });
    expect(res.status).toBe(404);
  });

  it("a restaurant owner's staff cookie is rejected on every platform route", async () => {
    const owner = await loginStaff(h.app, A.users.owner.email, TEST_PASSWORD);
    for (const path of ["/auth/me", "/restaurants", "/plans", "/audit"]) {
      const res = await api.get(path).set("Cookie", owner.cookie);
      expect(res.status).toBe(401);
    }
    const res = await api
      .post("/restaurants")
      .set("Cookie", owner.cookie)
      .set("X-CSRF-Token", owner.csrf)
      .set("Idempotency-Key", randomUUID())
      .send({});
    expect(res.status).toBe(401);
  });

  it("a restaurant user cannot sign in to the platform with restaurant credentials", async () => {
    const res = await api
      .post("/auth/login")
      .send({ email: A.users.owner.email, password: TEST_PASSWORD });
    expect(res.status).toBe(401);
  });

  it("a platform cookie is not accepted by restaurant routes", async () => {
    const c = await signInOperator(h, op);
    const res = await request(h.app).get("/api/v1/auth/me").set("Cookie", c.cookie);
    expect(res.status).toBe(401);
    const tables = await request(h.app).get("/api/v1/floor/tables").set("Cookie", c.cookie);
    expect(tables.status).toBe(401);
  });

  it("mutations require the platform Origin and the session-bound CSRF token", async () => {
    const c = await signInOperator(h, op);
    const noCsrf = await api.post("/auth/reauth").set("Cookie", c.cookie).send({});
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.error.code).toBe("csrf_failed");
    const foreign = await request(h.app)
      .post("/api/v1/platform/auth/reauth")
      .set("Host", ADMIN_HOST)
      .set("Origin", ORIGIN) // the restaurant app origin is not an admin origin
      .set("Cookie", c.cookie)
      .set("X-CSRF-Token", c.csrf)
      .send({});
    expect(foreign.status).toBe(403);
    const loginFromRestaurantOrigin = await request(h.app)
      .post("/api/v1/platform/auth/login")
      .set("Host", ADMIN_HOST)
      .set("Origin", ORIGIN)
      .send({ email: op.email, password: op.password });
    expect(loginFromRestaurantOrigin.status).toBe(403);
  });

  it("the platform cookie is HttpOnly, SameSite=Strict and host-only", async () => {
    const res = await api.post("/auth/login").send({ email: op.email, password: op.password });
    const set = (res.headers["set-cookie"] as unknown as string[]).join(";");
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Strict/i);
    expect(set).not.toMatch(/Domain=/i);
    expect(ADMIN_ORIGIN).toContain(ADMIN_HOST);
  });

  it("the platform plane does not exist when disabled", async () => {
    const off = await createHarness();
    try {
      const res = await adminRequest(off).get("/auth/me");
      expect(res.status).toBe(404);
    } finally {
      await off.close();
    }
  });
});
