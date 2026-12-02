/**
 * Production plan catalogue (docs/production-implementation/phase-1-foundation.md, audit item B-01).
 *
 * Before this migration, plans existed only in development fixtures, so a fresh production database resolved every
 * branch to "no plan" and every gated feature was denied. This migration ships the approved catalogue:
 *
 * - basic    (Basic):    dine-in. POS, tables, QR ordering, kitchen workflow and cash checkout. Menu management,
 *                        lunch/dinner menu scheduling and the waiter Floor screen are part of these features
 *                        (they are gated by `dine_in_pos` / `kitchen_workflow`, not by separate keys).
 * - standard (Standard): everything in Basic + online ordering storefront, pickup and delivery.
 *
 * Premium is deliberately NOT created: its contents are not approved by FORRES and would be identical to Standard.
 * Hot Pepper is deferred and has no feature key. No prices are stored here (the schema has no price columns).
 *
 * Rules:
 * - Stable key = `plans.code` (UNIQUE). Plan rows are created only when the code does not exist.
 * - Plan versions are immutable history: version 1 (+ its features) is created only for a plan that has NO version.
 *   A plan that already has versions (e.g. a development database seeded by fixtures) is left untouched, as are all
 *   subscriptions. Re-running is a no-op.
 * - Feature keys are a frozen copy (migrations must not change when application code changes). A test asserts that
 *   every key here exists in FEATURE_REGISTRY (apps/api/src/modules/entitlements).
 */
import { type Kysely, sql } from "kysely";

export const CATALOGUE_DINE_IN_FEATURES = [
  "table_management",
  "dine_in_pos",
  "table_qr_ordering",
  "kitchen_workflow",
  "cash_checkout",
] as const;

export const CATALOGUE_ONLINE_FEATURES = [
  "online_ordering",
  "pickup_ordering",
  "delivery_management",
] as const;

export interface CataloguePlan {
  code: string;
  name: string;
  features: readonly string[];
}

/** The approved production catalogue as shipped by this migration (frozen). */
export const PLAN_CATALOGUE: readonly CataloguePlan[] = [
  { code: "basic", name: "Basic", features: CATALOGUE_DINE_IN_FEATURES },
  {
    code: "standard",
    name: "Standard",
    features: [...CATALOGUE_DINE_IN_FEATURES, ...CATALOGUE_ONLINE_FEATURES],
  },
];

export async function up(db: Kysely<unknown>): Promise<void> {
  for (const plan of PLAN_CATALOGUE) {
    await sql`INSERT INTO app.plans (code, name) VALUES (${plan.code}, ${plan.name}) ON CONFLICT (code) DO NOTHING`.execute(
      db,
    );
    // Only a plan without any version gets version 1. Existing history is never rewritten.
    const created = await sql<{ id: string }>`
      INSERT INTO app.plan_versions (plan_id, version)
      SELECT p.id, 1 FROM app.plans p
       WHERE p.code = ${plan.code}
         AND NOT EXISTS (SELECT 1 FROM app.plan_versions v WHERE v.plan_id = p.id)
      RETURNING id`.execute(db);
    const versionId = created.rows[0]?.id;
    if (!versionId) continue;
    for (const featureKey of plan.features) {
      await sql`INSERT INTO app.plan_version_features (plan_version_id, feature_key) VALUES (${versionId}, ${featureKey})`.execute(
        db,
      );
    }
  }
}

export function down(): Promise<void> {
  return Promise.reject(
    new Error("Forward-only migrations: restore from backup or write a new migration."),
  );
}
