/**
 * Development and test fixtures. Runs with the MIGRATOR connection (platform rows such as brands are not writable by
 * the runtime role). NEVER imported by the running API or worker, and refuses to run outside development/test.
 *
 * Plans are NOT created here: the plan catalogue (Basic, Standard) is shipped by the migration
 * `2026120101_plan_catalogue`, so fixtures, tests and production all resolve the same plan rows.
 */
import { type Kysely, type Transaction, sql } from "kysely";
import { hashPassword } from "../../modules/identity/application/passwords.js";
import { STATIC_DEMO_STORE } from "../../modules/integrations/index.js";
import { newQrToken } from "../security/tokens.js";
import { assertFixtureEnvironment } from "./environment-guard.js";
import { DEFAULT_MENU_BACKFILL_SQL } from "./migrations/2026113001_menu_scheduling.js";
import type { Database, StaffRole } from "./schema.js";

/** Demo online-ordering setup: always open (00:00-24:00), pickup + delivery, Figma delivery tiers. */
export const DEMO_DELIVERY_TIERS = [
  { maxDistanceM: 2000, feeYen: 0, minOrderYen: 1500 },
  { maxDistanceM: 4000, feeYen: 300, minOrderYen: 2000 },
] as const;

export interface TenantFixture {
  brandId: string;
  tenantId: string;
  locationId: string;
  taxRates: { standard: string; reduced: string };
  users: Record<StaffRole, { id: string; email: string; password: string }>;
  tables: { id: string; name: string; qrToken: string }[];
  menu: { id: string; nameEn: string; priceYen: number }[];
  /** Public storefront link token (only when `online` was requested). */
  storeToken: string | null;
}

export interface FixtureOptions {
  /** Unique slug used in emails/names so several fixtures can coexist (tests create two tenants). */
  slug: string;
  password: string;
  /** A plan code from the migrated catalogue (`basic` | `standard`). Default `basic`. */
  planCode?: string;
  subscriptionStatus?: "trial" | "active" | "past_due" | "suspended" | "cancelled" | "expired";
  brandHost?: string;
  tables?: { name: string; capacity: number; area: string }[];
  /** Configure online ordering (settings, always-open hours, delivery tiers, storefront link). */
  online?: boolean;
  /**
   * Create the default All-Day menu holding every item, exactly like the menu-scheduling migration does for existing
   * branches (default true). `false` simulates data from before that migration.
   */
  defaultMenu?: boolean;
}

const DEFAULT_TABLES = [
  ...["A-1", "A-2", "A-3", "A-4", "A-5", "A-6", "A-7", "A-8"].map((name, i) => ({
    name,
    capacity: [4, 2, 2, 4, 4, 6, 2, 2][i] ?? 2,
    area: "1F Hall",
  })),
  ...["C-1", "C-2", "C-3", "C-4"].map((name) => ({ name, capacity: 1, area: "Counter" })),
];

// Alcohol stays at the standard rate for takeout; other food and drink use the reduced (8%) takeout rate.
const ALCOHOL = new Set(["Draft beer (M)", "Highball"]);

// Demo menu content (restaurant data, not UI translations).
const DEMO_MENU: { category: [string, string]; items: [string, string, number, string?][] }[] = [
  {
    category: ["フード", "Food"],
    items: [
      ["から揚げ定食", "Karaage set meal", 980, "Crispy fried chicken with rice and miso soup"],
      ["醤油ラーメン", "Shoyu ramen", 850, "Soy sauce broth, chashu, egg"],
      ["焼き鮭定食", "Grilled salmon set", 1080],
      ["天ぷらそば", "Tempura soba", 920],
      ["枝豆", "Edamame", 380],
      ["だし巻き卵", "Dashimaki tamago", 480],
    ],
  },
  {
    category: ["ドリンク", "Drinks"],
    items: [
      ["生ビール（中）", "Draft beer (M)", 550],
      ["ハイボール", "Highball", 480],
      ["烏龍茶", "Oolong tea", 300],
      ["緑茶", "Green tea", 250],
    ],
  },
  {
    category: ["デザート", "Desserts"],
    items: [
      ["抹茶アイス", "Matcha ice cream", 420],
      ["わらび餅", "Warabi mochi", 450],
    ],
  },
  { category: ["セット", "Sets"], items: [["日替わりランチ", "Daily lunch set", 1200]] },
];

const ROLES: readonly StaffRole[] = ["owner", "manager", "cashier", "waiter", "kitchen"];

/** One staff user per role, `<role>@<slug>.example.test`. Platform rows: created outside the tenant transaction. */
async function createStaffUsers(
  db: Kysely<Database>,
  slug: string,
  password: string,
): Promise<TenantFixture["users"]> {
  const passwordHash = await hashPassword(password);
  const users = {} as TenantFixture["users"];
  for (const role of ROLES) {
    const email = `${role}@${slug}.example.test`;
    const displayName = `${role[0]?.toUpperCase() ?? ""}${role.slice(1)} (${slug})`;
    const u = await db
      .insertInto("users")
      .values({ email, password_hash: passwordHash, display_name: displayName })
      .returning("id")
      .executeTakeFirstOrThrow();
    users[role] = { id: u.id, email, password };
  }
  return users;
}

export async function createTenantFixture(
  db: Kysely<Database>,
  opts: FixtureOptions,
): Promise<TenantFixture> {
  // Demo tenants carry a known password and are assigned plans directly: never in staging/production.
  assertFixtureEnvironment(process.env);

  const brand = await db
    .insertInto("brands")
    .values({ display_name: "Brand Placeholder", short_mark: "R", primary_color: "#db020e" })
    .returning("id")
    .executeTakeFirstOrThrow();
  if (opts.brandHost) {
    await db
      .insertInto("brand_domains")
      .values({ host: opts.brandHost, brand_id: brand.id })
      .onConflict((oc) => oc.column("host").doUpdateSet({ brand_id: brand.id }))
      .execute();
  }

  const users = await createStaffUsers(db, opts.slug, opts.password);

  const tenantId = (await sql<{ id: string }>`SELECT uuidv7() AS id`.execute(db)).rows[0]?.id;
  if (!tenantId) throw new Error("uuidv7() failed");

  return db.transaction().execute(async (tx) => {
    await sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`.execute(tx);
    await tx
      .insertInto("tenants")
      .values({ id: tenantId, brand_id: brand.id, name: `Tenant ${opts.slug}` })
      .execute();
    return createBranch(tx, { brandId: brand.id, tenantId, users, members: [] }, opts);
  });
}

export interface BranchFixtureOptions {
  /** Unique slug for this branch's staff accounts. */
  slug: string;
  password: string;
  planCode?: string;
  subscriptionStatus?: NonNullable<FixtureOptions["subscriptionStatus"]>;
  online?: boolean;
  /** Existing users (e.g. branch A's owner) who ALSO get a membership at the new branch, with the given role. */
  alsoMembers?: { userId: string; role: StaffRole }[];
}

/**
 * Adds a second (third, ...) branch to an EXISTING tenant: its own staff accounts, tax rates, tables, menu, default
 * menu and subscription. Used by the branch-isolation tests (same tenant, so tenant RLS does not separate them).
 */
export async function addBranchFixture(
  db: Kysely<Database>,
  tenant: Pick<TenantFixture, "tenantId" | "brandId">,
  opts: BranchFixtureOptions,
): Promise<TenantFixture> {
  assertFixtureEnvironment(process.env);
  const users = await createStaffUsers(db, opts.slug, opts.password);
  return db.transaction().execute(async (tx) => {
    await sql`SELECT set_config('app.tenant_id', ${tenant.tenantId}, true)`.execute(tx);
    return createBranch(
      tx,
      { ...tenant, users, members: opts.alsoMembers ?? [] },
      { ...opts, defaultMenu: true },
    );
  });
}

/** Creates one branch (location) with everything a working store needs. Runs inside the tenant transaction. */
async function createBranch(
  tx: Transaction<Database>,
  branch: {
    brandId: string;
    tenantId: string;
    users: TenantFixture["users"];
    members: { userId: string; role: StaffRole }[];
  },
  opts: Omit<FixtureOptions, "password" | "brandHost">,
): Promise<TenantFixture> {
  const { tenantId, users } = branch;
  const location = await tx
    .insertInto("locations")
    .values({ tenant_id: tenantId, name: `Sample Store (${opts.slug})` })
    .returning("id")
    .executeTakeFirstOrThrow();
  const standard = await tx
    .insertInto("tax_rates")
    .values({ tenant_id: tenantId, location_id: location.id, code: "standard", rate_bp: 1000 })
    .returning("id")
    .executeTakeFirstOrThrow();
  const reduced = await tx
    .insertInto("tax_rates")
    .values({ tenant_id: tenantId, location_id: location.id, code: "reduced", rate_bp: 800 })
    .returning("id")
    .executeTakeFirstOrThrow();

  for (const role of ROLES) {
    await tx
      .insertInto("location_memberships")
      .values({ tenant_id: tenantId, location_id: location.id, user_id: users[role].id, role })
      .execute();
  }
  for (const m of branch.members) {
    await tx
      .insertInto("location_memberships")
      .values({ tenant_id: tenantId, location_id: location.id, user_id: m.userId, role: m.role })
      .execute();
  }

  const planVersion = await tx
    .selectFrom("plan_versions as pv")
    .innerJoin("plans as p", "p.id", "pv.plan_id")
    .select("pv.id")
    .where("p.code", "=", opts.planCode ?? "basic")
    .where("pv.version", "=", 1)
    .executeTakeFirstOrThrow();
  await tx
    .insertInto("subscriptions")
    .values({
      tenant_id: tenantId,
      location_id: location.id,
      plan_version_id: planVersion.id,
      status: opts.subscriptionStatus ?? "active",
      starts_at: new Date(Date.now() - 86_400_000),
    })
    .execute();

  const tables: TenantFixture["tables"] = [];
  for (const [i, t] of (opts.tables ?? DEFAULT_TABLES).entries()) {
    const row = await tx
      .insertInto("restaurant_tables")
      .values({
        tenant_id: tenantId,
        location_id: location.id,
        name: t.name,
        capacity: t.capacity,
        area: t.area,
        sort_order: i,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const qrToken = newQrToken();
    await tx
      .insertInto("table_qr_tokens")
      .values({ token: qrToken, tenant_id: tenantId, location_id: location.id, table_id: row.id })
      .execute();
    tables.push({ id: row.id, name: t.name, qrToken });
  }

  const menu: TenantFixture["menu"] = [];
  for (const [ci, cat] of DEMO_MENU.entries()) {
    const c = await tx
      .insertInto("menu_categories")
      .values({ tenant_id: tenantId, location_id: location.id, sort_order: ci })
      .returning("id")
      .executeTakeFirstOrThrow();
    await tx
      .insertInto("menu_category_translations")
      .values([
        { tenant_id: tenantId, category_id: c.id, locale: "ja", name: cat.category[0] },
        { tenant_id: tenantId, category_id: c.id, locale: "en", name: cat.category[1] },
      ])
      .execute();
    for (const [ii, [ja, en, price, desc]] of cat.items.entries()) {
      const item = await tx
        .insertInto("menu_items")
        .values({
          tenant_id: tenantId,
          location_id: location.id,
          category_id: c.id,
          price_yen: price,
          tax_rate_id: standard.id,
          takeout_tax_rate_id: ALCOHOL.has(en) ? standard.id : reduced.id,
          sort_order: ii,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await tx
        .insertInto("menu_item_translations")
        .values([
          {
            tenant_id: tenantId,
            menu_item_id: item.id,
            locale: "ja",
            name: ja,
            description: null,
          },
          {
            tenant_id: tenantId,
            menu_item_id: item.id,
            locale: "en",
            name: en,
            description: desc ?? null,
          },
        ])
        .execute();
      menu.push({ id: item.id, nameEn: en, priceYen: price });
    }
  }

  if (opts.defaultMenu !== false) await sql.raw(DEFAULT_MENU_BACKFILL_SQL).execute(tx);

  let storeToken: string | null = null;
  if (opts.online) {
    await tx
      .insertInto("online_ordering_settings")
      .values({
        tenant_id: tenantId,
        location_id: location.id,
        is_enabled: true,
        pickup_enabled: true,
        delivery_enabled: true,
        pickup_prep_minutes: 10,
        pickup_slot_minutes: 15,
        pickup_days_ahead: 1,
        delivery_prep_minutes: 40,
        min_order_yen: 1000,
        store_latitude: STATIC_DEMO_STORE.latitude,
        store_longitude: STATIC_DEMO_STORE.longitude,
        checkout_note_ja: "アレルギーがある場合は、ご注文時にお知らせください",
        checkout_note_en: "Please tell us about any allergies when ordering",
      })
      .execute();
    await tx
      .insertInto("online_ordering_hours")
      .values(
        [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
          tenant_id: tenantId,
          location_id: location.id,
          weekday,
          opens_at: "00:00",
          closes_at: "24:00:00",
        })),
      )
      .execute();
    await tx
      .insertInto("delivery_fee_tiers")
      .values(
        DEMO_DELIVERY_TIERS.map((t) => ({
          tenant_id: tenantId,
          location_id: location.id,
          max_distance_m: t.maxDistanceM,
          fee_yen: t.feeYen,
          min_order_yen: t.minOrderYen,
        })),
      )
      .execute();
    storeToken = newQrToken();
    await tx
      .insertInto("online_store_links")
      .values({ token: storeToken, tenant_id: tenantId, location_id: location.id })
      .execute();
  }

  return {
    brandId: branch.brandId,
    tenantId,
    locationId: location.id,
    taxRates: { standard: standard.id, reduced: reduced.id },
    users,
    tables,
    menu,
    storeToken,
  };
}
