/**
 * Direct SQL boundaries of the rp_platform role (spec "DB role rp_platform") and of the restaurant runtime role on the
 * new platform tables. These hold even if application code were compromised.
 */
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantFixture } from "../../src/infrastructure/database/fixtures.js";
import { type Harness, createHarness } from "../helpers/harness.js";
import { setupOperator } from "../helpers/platform.js";

let h: Harness;
let A: TenantFixture;
let B: TenantFixture;
const platformDb = () => {
  if (!h.deps.platform) throw new Error("platform not enabled");
  return h.deps.platform.db;
};

/** Runs a statement as rp_platform and returns the Postgres error code (or "ok"). */
async function asPlatform(statement: string): Promise<string> {
  try {
    await sql.raw(statement).execute(platformDb());
    return "ok";
  } catch (err) {
    return (err as { code?: string }).code ?? "error";
  }
}
const DENIED = "42501"; // insufficient_privilege

beforeAll(async () => {
  h = await createHarness({ platform: true });
  [A, B] = await Promise.all([h.fixture({ online: true, planCode: "standard" }), h.fixture()]);
  await setupOperator(h, "support");
});
afterAll(async () => h.close());

describe("rp_platform: cross-tenant only on the allow-listed tables", () => {
  it("sees every tenant, branch and subscription (no tenant context needed)", async () => {
    const tenants = await platformDb()
      .selectFrom("tenants")
      .select("id")
      .where("id", "in", [A.tenantId, B.tenantId])
      .execute();
    expect(tenants).toHaveLength(2);
    const subs = await platformDb()
      .selectFrom("subscriptions")
      .select("id")
      .where("location_id", "in", [A.locationId, B.locationId])
      .execute();
    expect(subs).toHaveLength(2);
  });

  it.each([
    "orders",
    "order_items",
    "payments",
    "receipts",
    "online_orders",
    "online_order_contacts",
    "kitchen_tickets",
    "table_sessions",
    "guest_sessions",
    "menu_items",
    "menu_item_images",
    "audit_events",
    "idempotency_records",
    "outbox_events",
    "online_store_links",
    "table_qr_tokens",
  ])(
    "has NO access to %s (orders, payments, customer PII, tenant audit, secrets)",
    async (table) => {
      expect(await asPlatform(`SELECT 1 FROM app.${table} LIMIT 1`)).toBe(DENIED);
    },
  );

  it("cannot read password hashes or session tokens of restaurant users", async () => {
    expect(await asPlatform("SELECT password_hash FROM app.users LIMIT 1")).toBe(DENIED);
    expect(await asPlatform("SELECT id, email, status FROM app.users LIMIT 1")).toBe("ok");
    expect(await asPlatform("SELECT token_hash FROM app.staff_sessions LIMIT 1")).toBe(DENIED);
    expect(await asPlatform("UPDATE app.users SET status = 'disabled' WHERE false")).toBe(DENIED);
  });

  it("cannot create operators or change an operator's role/email (CLI under the migrator only)", async () => {
    expect(
      await asPlatform(
        "INSERT INTO app.platform_operators (email, display_name, role, created_by) VALUES ('x@y.z','x','super_admin','x')",
      ),
    ).toBe(DENIED);
    expect(await asPlatform("UPDATE app.platform_operators SET role = 'super_admin'")).toBe(DENIED);
    expect(await asPlatform("UPDATE app.platform_operators SET email = 'x@y.z'")).toBe(DENIED);
  });

  it("cannot change plans, brands or staff memberships, or delete restaurants", async () => {
    expect(await asPlatform("UPDATE app.plans SET name = 'x'")).toBe(DENIED);
    expect(
      await asPlatform("INSERT INTO app.plan_version_features VALUES (gen_random_uuid(), 'x')"),
    ).toBe(DENIED);
    expect(await asPlatform("UPDATE app.brands SET display_name = 'x'")).toBe(DENIED);
    expect(await asPlatform("DELETE FROM app.location_memberships")).toBe(DENIED);
    expect(
      await asPlatform(
        "INSERT INTO app.location_memberships SELECT * FROM app.location_memberships LIMIT 0",
      ),
    ).toBe(DENIED);
    expect(await asPlatform("DELETE FROM app.tenants")).toBe(DENIED);
    expect(await asPlatform("DELETE FROM app.subscriptions")).toBe(DENIED);
    expect(await asPlatform("UPDATE app.tax_rates SET rate_bp = 0")).toBe(DENIED);
  });

  it("is not a superuser, cannot bypass RLS and does not own the tables", async () => {
    const role = await sql<{ rolsuper: boolean; rolbypassrls: boolean }>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`.execute(
      platformDb(),
    );
    expect(role.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
    const owned = await sql<{ n: string }>`
      SELECT count(*) AS n FROM pg_tables WHERE schemaname = 'app' AND tableowner = current_user`.execute(
      platformDb(),
    );
    expect(owned.rows[0]?.n).toBe("0");
  });
});

describe("platform audit trail is append-only for EVERY role", () => {
  it("rp_platform cannot update or delete audit rows", async () => {
    expect(await asPlatform("UPDATE app.platform_audit_events SET action = 'x'")).toBe(DENIED);
    expect(await asPlatform("DELETE FROM app.platform_audit_events")).toBe(DENIED);
  });

  it("even the table owner (migrator) is stopped by the trigger", async () => {
    await expect(
      sql`UPDATE app.platform_audit_events SET action = 'tampered'`.execute(h.migratorDb),
    ).rejects.toThrow(/append-only/);
    await expect(sql`DELETE FROM app.platform_audit_events`.execute(h.migratorDb)).rejects.toThrow(
      /append-only/,
    );
    await expect(sql`TRUNCATE app.platform_audit_events`.execute(h.migratorDb)).rejects.toThrow(
      /append-only/,
    );
  });
});

describe("restaurant runtime role cannot touch platform identity", () => {
  it.each([
    "platform_operators",
    "platform_sessions",
    "platform_recovery_codes",
    "platform_operator_setup_tokens",
    "platform_audit_events",
    "platform_idempotency_records",
  ])("rp_app has no access to %s", async (table) => {
    await expect(
      sql.raw(`SELECT 1 FROM app.${table} LIMIT 1`).execute(h.deps.db),
    ).rejects.toMatchObject({
      code: DENIED,
    });
  });

  it("rp_app cannot delete invitation or reset history", async () => {
    await expect(sql`DELETE FROM app.user_invitations`.execute(h.deps.db)).rejects.toMatchObject({
      code: DENIED,
    });
    await expect(
      sql`DELETE FROM app.password_reset_tokens`.execute(h.deps.db),
    ).rejects.toMatchObject({
      code: DENIED,
    });
  });

  it("tenant RLS for the runtime role is unchanged (no context = no tenant rows)", async () => {
    const rows = await h.deps.db.selectFrom("tenants").select("id").execute();
    expect(rows).toHaveLength(0);
    const subs = await h.deps.db.selectFrom("subscriptions").select("id").execute();
    expect(subs).toHaveLength(0);
  });
});
