/**
 * Plan definitions (Restaurant Admin): 食べ放題 / 飲み放題 / コース with a price per person, a time limit, the
 * last-order warning and the included items. Running a plan on a table belongs to `orders` (session plans).
 */
import type { Tx } from "../../infrastructure/database/db.js";
import { Errors } from "../../shared/errors/app-error.js";

export interface PlanInput {
  nameJa: string;
  nameEn?: string | null | undefined;
  descriptionJa?: string | null | undefined;
  descriptionEn?: string | null | undefined;
  pricePerPersonYen: number;
  taxRateId: string;
  durationMinutes: number;
  lastOrderMinutes: number;
  isActive?: boolean | undefined;
  sortOrder?: number | undefined;
  itemIds: readonly string[];
}

export interface PlanView {
  id: string;
  name: { ja: string; en: string | null };
  description: { ja: string | null; en: string | null };
  pricePerPersonYen: number;
  taxRateId: string;
  taxRateBp: number;
  durationMinutes: number;
  lastOrderMinutes: number;
  isActive: boolean;
  sortOrder: number;
  version: number;
  itemIds: string[];
}

export async function listPlans(
  tx: Tx,
  locationId: string,
  opts: { activeOnly: boolean } = { activeOnly: false },
): Promise<PlanView[]> {
  let q = tx
    .selectFrom("menu_plans as p")
    .innerJoin("tax_rates as tr", "tr.id", "p.tax_rate_id")
    .selectAll("p")
    .select("tr.rate_bp")
    .where("p.location_id", "=", locationId);
  if (opts.activeOnly) q = q.where("p.is_active", "=", true);
  const plans = await q.orderBy("p.sort_order").orderBy("p.id").execute();
  if (plans.length === 0) return [];
  const items = await tx
    .selectFrom("menu_plan_items")
    .select(["plan_id", "menu_item_id"])
    .where(
      "plan_id",
      "in",
      plans.map((p) => p.id),
    )
    .execute();
  return plans.map((p) => ({
    id: p.id,
    name: { ja: p.name_ja, en: p.name_en },
    description: { ja: p.description_ja, en: p.description_en },
    pricePerPersonYen: p.price_per_person_yen,
    taxRateId: p.tax_rate_id,
    taxRateBp: p.rate_bp,
    durationMinutes: p.duration_minutes,
    lastOrderMinutes: p.last_order_minutes,
    isActive: p.is_active,
    sortOrder: p.sort_order,
    version: p.version,
    itemIds: items.filter((i) => i.plan_id === p.id).map((i) => i.menu_item_id),
  }));
}

async function assertRefs(tx: Tx, locationId: string, input: PlanInput): Promise<void> {
  if (input.lastOrderMinutes >= input.durationMinutes)
    throw Errors.validation({ lastOrderMinutes: "must be shorter than the time limit" });
  if (new Set(input.itemIds).size !== input.itemIds.length)
    throw Errors.validation({ itemIds: "duplicate item" });
  const tax = await tx
    .selectFrom("tax_rates")
    .select("id")
    .where("id", "=", input.taxRateId)
    .where("location_id", "=", locationId)
    .executeTakeFirst();
  if (!tax)
    throw Errors.unprocessable("invalid_tax_rate", "Tax rate does not belong to this location");
  if (input.itemIds.length > 0) {
    const found = await tx
      .selectFrom("menu_items")
      .select("id")
      .where("location_id", "=", locationId)
      .where("id", "in", [...input.itemIds])
      .where("deleted_at", "is", null)
      .execute();
    if (found.length !== input.itemIds.length)
      throw Errors.unprocessable("item_not_found", "Unknown menu item");
  }
}

async function writeItems(
  tx: Tx,
  tenantId: string,
  locationId: string,
  planId: string,
  itemIds: readonly string[],
): Promise<void> {
  await tx.deleteFrom("menu_plan_items").where("plan_id", "=", planId).execute();
  if (itemIds.length > 0)
    await tx
      .insertInto("menu_plan_items")
      .values(
        itemIds.map((menuItemId) => ({
          tenant_id: tenantId,
          location_id: locationId,
          plan_id: planId,
          menu_item_id: menuItemId,
        })),
      )
      .execute();
}

const columns = (input: PlanInput) => ({
  name_ja: input.nameJa.trim(),
  name_en: input.nameEn?.trim() || null,
  description_ja: input.descriptionJa?.trim() || null,
  description_en: input.descriptionEn?.trim() || null,
  price_per_person_yen: input.pricePerPersonYen,
  tax_rate_id: input.taxRateId,
  duration_minutes: input.durationMinutes,
  last_order_minutes: input.lastOrderMinutes,
});

export async function createPlan(
  tx: Tx,
  tenantId: string,
  locationId: string,
  input: PlanInput,
): Promise<string> {
  await assertRefs(tx, locationId, input);
  const plan = await tx
    .insertInto("menu_plans")
    .values({
      tenant_id: tenantId,
      location_id: locationId,
      ...columns(input),
      is_active: input.isActive ?? true,
      sort_order: input.sortOrder ?? 0,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await writeItems(tx, tenantId, locationId, plan.id, input.itemIds);
  return plan.id;
}

/**
 * Edits a plan. Tables already running it keep their price, persons and time limit (snapshots); the item list is
 * live, so adding a forgotten dish reaches tables at once.
 */
export async function updatePlan(
  tx: Tx,
  tenantId: string,
  locationId: string,
  planId: string,
  version: number,
  input: PlanInput,
): Promise<void> {
  const own = await tx
    .selectFrom("menu_plans")
    .select("id")
    .where("id", "=", planId)
    .where("location_id", "=", locationId)
    .executeTakeFirst();
  if (!own) throw Errors.notFound("plan");
  await assertRefs(tx, locationId, input);
  const res = await tx
    .updateTable("menu_plans")
    .set((eb) => ({
      ...columns(input),
      ...(input.isActive === undefined ? {} : { is_active: input.isActive }),
      ...(input.sortOrder === undefined ? {} : { sort_order: input.sortOrder }),
      version: eb("version", "+", 1),
      updated_at: new Date(),
    }))
    .where("id", "=", planId)
    .where("version", "=", version)
    .executeTakeFirst();
  if (res.numUpdatedRows === 0n)
    throw Errors.conflict("version_conflict", "The plan was changed by someone else");
  await writeItems(tx, tenantId, locationId, planId, input.itemIds);
}

/** Deletes a plan that was never used; a used plan is kept for history and can only be deactivated. */
export async function deletePlan(
  tx: Tx,
  locationId: string,
  planId: string,
  version: number,
): Promise<void> {
  const own = await tx
    .selectFrom("menu_plans")
    .select("version")
    .where("id", "=", planId)
    .where("location_id", "=", locationId)
    .executeTakeFirst();
  if (!own) throw Errors.notFound("plan");
  if (own.version !== version)
    throw Errors.conflict("version_conflict", "The plan was changed by someone else");
  const used = await tx
    .selectFrom("table_session_plans")
    .select("id")
    .where("plan_id", "=", planId)
    .limit(1)
    .executeTakeFirst();
  if (used) throw Errors.conflict("plan_in_use", "This plan has been used: deactivate it instead");
  await tx.deleteFrom("menu_plans").where("id", "=", planId).execute();
}
