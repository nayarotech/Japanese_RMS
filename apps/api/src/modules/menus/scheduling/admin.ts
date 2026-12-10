/**
 * Restaurant Admin: named menus, their weekly schedules and item assignments. Owners/managers only (`menu.manage`,
 * checked by the routes); tenant- and branch-scoped (RLS + explicit location filter + composite foreign keys).
 *
 * A menu is saved as ONE unit (details + schedule + items) in one transaction with optimistic concurrency, so two
 * managers editing the same menu cannot silently overwrite each other. Every change is audited and emits
 * `menu.availability.changed`, so open POS screens and table menus refresh.
 */
import type { Tx } from "../../../infrastructure/database/db.js";
import { appendOutbox } from "../../../infrastructure/events/outbox.js";
import { AppError, Errors } from "../../../shared/errors/app-error.js";
import type { StaffContext } from "../../../shared/types/access-context.js";
import { recordAudit } from "../../audit/index.js";
import {
  type AvailabilityMode,
  type MenuType,
  type ScheduleWindow,
  validateMenuWindows,
} from "../domain/availability.js";
import { type StoredMenu, loadMenus } from "./availability.js";

export const MAX_ITEMS_PER_MENU = 500;
export const MAX_MENUS_PER_LOCATION = 30;

export interface MenuInput {
  nameJa: string;
  nameEn?: string | null | undefined;
  descriptionJa?: string | null | undefined;
  descriptionEn?: string | null | undefined;
  menuType: MenuType;
  availabilityMode: AvailabilityMode;
  isActive: boolean;
  displayOrder: number;
  schedules: ScheduleWindow[];
  /** Assigned items in display order. */
  itemIds: string[];
  /** Price of an item on this menu; missing or null = the item's normal price. Keys must be in itemIds. */
  itemPrices?: Record<string, number | null> | undefined;
}

export interface MenuAdminView {
  id: string;
  name: { ja: string; en: string | null };
  description: { ja: string | null; en: string | null };
  menuType: MenuType;
  availabilityMode: AvailabilityMode;
  isActive: boolean;
  displayOrder: number;
  version: number;
  updatedAt: Date;
  schedules: (ScheduleWindow & { isOvernight: boolean })[];
  itemIds: string[];
  itemPrices: Record<string, number>;
}

const toView = (m: StoredMenu): MenuAdminView => ({
  id: m.id,
  name: m.name,
  description: m.description,
  menuType: m.menuType,
  availabilityMode: m.availabilityMode,
  isActive: m.isActive,
  displayOrder: m.displayOrder,
  version: m.version,
  updatedAt: m.updatedAt,
  schedules: m.windows,
  itemIds: m.itemIds,
  itemPrices: m.itemPrices,
});

export async function listMenus(
  tx: Tx,
  locationId: string,
): Promise<{ menus: MenuAdminView[]; unassignedItemIds: string[] }> {
  const [menus, items] = await Promise.all([
    loadMenus(tx, locationId),
    tx
      .selectFrom("menu_items")
      .select("id")
      .where("location_id", "=", locationId)
      .where("is_active", "=", true)
      .execute(),
  ]);
  const assigned = new Set(menus.flatMap((m) => m.itemIds));
  return {
    menus: menus.map(toView),
    // Active items that are on no menu cannot be ordered anywhere: the admin screen warns about them.
    unassignedItemIds: items.map((i) => i.id).filter((id) => !assigned.has(id)),
  };
}

const clean = (s: string | null | undefined): string | null => {
  const v = s?.trim();
  return v ? v : null;
};

async function validate(tx: Tx, locationId: string, input: MenuInput): Promise<void> {
  if (input.availabilityMode === "operating_hours" && input.schedules.length > 0) {
    throw Errors.unprocessable(
      "invalid_menu_schedule",
      "A menu that follows operating hours has no own schedule",
      { problem: "schedule_not_allowed" },
    );
  }
  const problem = validateMenuWindows(input.schedules);
  if (problem) throw Errors.unprocessable("invalid_menu_schedule", problem, { problem });
  const unique = new Set(input.itemIds);
  if (unique.size !== input.itemIds.length) throw Errors.validation({ itemIds: "duplicate item" });
  const stray = Object.keys(input.itemPrices ?? {}).filter((id) => !unique.has(id));
  if (stray.length > 0)
    throw Errors.validation({ itemPrices: "price for an item not on this menu" });
  if (unique.size > MAX_ITEMS_PER_MENU)
    throw Errors.validation({ itemIds: `at most ${String(MAX_ITEMS_PER_MENU)} items` });
  if (unique.size > 0) {
    // Only this branch's items can be assigned (the composite foreign key enforces the same in the database).
    const found = await tx
      .selectFrom("menu_items")
      .select("id")
      .where("location_id", "=", locationId)
      .where("id", "in", [...unique])
      .where("deleted_at", "is", null)
      .execute();
    if (found.length !== unique.size) {
      const known = new Set(found.map((r) => r.id));
      throw Errors.unprocessable("invalid_menu_items", "Unknown menu item", {
        menuItemIds: [...unique].filter((id) => !known.has(id)),
      });
    }
  }
}

async function assertNameFree(
  tx: Tx,
  locationId: string,
  nameJa: string,
  exceptId: string | null,
): Promise<void> {
  const rows = await tx
    .selectFrom("menus")
    .select(["id", "name_ja"])
    .where("location_id", "=", locationId)
    .execute();
  const key = nameJa.trim().toLowerCase();
  if (rows.some((r) => r.id !== exceptId && r.name_ja.trim().toLowerCase() === key))
    throw Errors.conflict("menu_name_taken", "Another menu of this store already has this name");
}

/** A concurrent insert of the same name loses at the unique index: report it as the same conflict. */
function mapUniqueViolation(err: unknown): never {
  const e = err as { code?: string; constraint?: string };
  if (e.code === "23505" && e.constraint === "menus_location_name_uq")
    throw Errors.conflict("menu_name_taken", "Another menu of this store already has this name");
  throw err;
}

async function replaceChildren(
  tx: Tx,
  ctx: StaffContext,
  menuId: string,
  input: MenuInput,
): Promise<void> {
  await tx.deleteFrom("menu_schedules").where("menu_id", "=", menuId).execute();
  if (input.schedules.length > 0) {
    await tx
      .insertInto("menu_schedules")
      .values(
        input.schedules.map((w) => ({
          tenant_id: ctx.tenantId,
          location_id: ctx.locationId,
          menu_id: menuId,
          day_of_week: w.dayOfWeek,
          start_time: w.startTime,
          end_time: w.endTime === "24:00" ? "24:00:00" : w.endTime,
          is_active: w.isActive,
        })),
      )
      .execute();
  }
  await tx.deleteFrom("menu_item_assignments").where("menu_id", "=", menuId).execute();
  if (input.itemIds.length > 0) {
    await tx
      .insertInto("menu_item_assignments")
      .values(
        input.itemIds.map((itemId, i) => ({
          tenant_id: ctx.tenantId,
          location_id: ctx.locationId,
          menu_id: menuId,
          menu_item_id: itemId,
          display_order: i,
          price_yen: input.itemPrices?.[itemId] ?? null,
        })),
      )
      .execute();
  }
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Compact, comparable summary for the audit trail (no personal data). */
function auditSummary(v: {
  name: { ja: string; en: string | null };
  menuType: MenuType;
  availabilityMode: AvailabilityMode;
  isActive: boolean;
  displayOrder: number;
  schedules: ScheduleWindow[];
  itemIds: string[];
  itemPrices?: Record<string, number | null> | undefined;
}) {
  return {
    nameJa: v.name.ja,
    nameEn: v.name.en,
    menuType: v.menuType,
    availabilityMode: v.availabilityMode,
    isActive: v.isActive,
    displayOrder: v.displayOrder,
    schedule: v.schedules.map(
      (w) => `${DAYS[w.dayOfWeek] ?? "?"} ${w.startTime}-${w.endTime}${w.isActive ? "" : " (off)"}`,
    ),
    itemCount: v.itemIds.length,
    // Own prices on this menu, so price changes show up in the audit trail.
    itemPrices: Object.fromEntries(
      Object.entries(v.itemPrices ?? {}).filter(([, p]) => p !== null),
    ),
  };
}

function inputSummary(input: MenuInput) {
  return auditSummary({
    name: { ja: input.nameJa.trim(), en: clean(input.nameEn) },
    menuType: input.menuType,
    availabilityMode: input.availabilityMode,
    isActive: input.isActive,
    displayOrder: input.displayOrder,
    schedules: input.schedules,
    itemIds: input.itemIds,
    itemPrices: input.itemPrices,
  });
}

async function emitChanged(
  tx: Tx,
  ctx: StaffContext,
  menuId: string,
  change: "created" | "updated" | "deleted",
): Promise<void> {
  await appendOutbox(tx, ctx.tenantId, ctx.locationId, {
    type: "menu.availability.changed",
    payload: { menuId, change },
  });
}

export async function createMenu(tx: Tx, ctx: StaffContext, input: MenuInput): Promise<string> {
  await validate(tx, ctx.locationId, input);
  await assertNameFree(tx, ctx.locationId, input.nameJa, null);
  const count = await tx
    .selectFrom("menus")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("location_id", "=", ctx.locationId)
    .executeTakeFirstOrThrow();
  if (Number(count.n) >= MAX_MENUS_PER_LOCATION)
    throw Errors.unprocessable(
      "too_many_menus",
      "This store already has the maximum number of menus",
    );
  const row = await tx
    .insertInto("menus")
    .values({
      tenant_id: ctx.tenantId,
      location_id: ctx.locationId,
      name_ja: input.nameJa.trim(),
      name_en: clean(input.nameEn),
      description_ja: clean(input.descriptionJa),
      description_en: clean(input.descriptionEn),
      menu_type: input.menuType,
      availability_mode: input.availabilityMode,
      is_active: input.isActive,
      display_order: input.displayOrder,
      created_by: ctx.userId,
      updated_by: ctx.userId,
    })
    .returning("id")
    .executeTakeFirstOrThrow()
    .catch(mapUniqueViolation);
  await replaceChildren(tx, ctx, row.id, input);
  await recordAudit(tx, ctx, {
    action: "menu.created",
    targetType: "menu",
    targetId: row.id,
    metadata: { after: inputSummary(input) },
  });
  await emitChanged(tx, ctx, row.id, "created");
  return row.id;
}

async function lockMenu(tx: Tx, locationId: string, menuId: string): Promise<StoredMenu> {
  const row = await tx
    .selectFrom("menus")
    .select("id")
    .where("id", "=", menuId)
    .where("location_id", "=", locationId)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw Errors.notFound("menu");
  const menu = (await loadMenus(tx, locationId)).find((m) => m.id === menuId);
  if (!menu) throw Errors.notFound("menu");
  return menu;
}

const versionConflict = () =>
  Errors.conflict("version_conflict", "This menu was changed by someone else");

/** Replaces details, schedule and items atomically. `version` must be the one the manager loaded. */
export async function updateMenu(
  tx: Tx,
  ctx: StaffContext,
  menuId: string,
  version: number,
  input: MenuInput,
): Promise<number> {
  // Row lock first: a concurrent save of the same menu waits here, then sees the new version and is rejected.
  const before = await lockMenu(tx, ctx.locationId, menuId);
  if (before.version !== version) throw versionConflict();
  await validate(tx, ctx.locationId, input);
  await assertNameFree(tx, ctx.locationId, input.nameJa, menuId);
  const res = await tx
    .updateTable("menus")
    .set((eb) => ({
      name_ja: input.nameJa.trim(),
      name_en: clean(input.nameEn),
      description_ja: clean(input.descriptionJa),
      description_en: clean(input.descriptionEn),
      menu_type: input.menuType,
      availability_mode: input.availabilityMode,
      is_active: input.isActive,
      display_order: input.displayOrder,
      version: eb("version", "+", 1),
      updated_by: ctx.userId,
      updated_at: new Date(),
    }))
    .where("id", "=", menuId)
    .where("location_id", "=", ctx.locationId)
    .where("version", "=", version)
    .returning("version")
    .executeTakeFirst()
    .catch(mapUniqueViolation);
  if (!res) throw versionConflict();
  await replaceChildren(tx, ctx, menuId, input);
  const added = input.itemIds.filter((id) => !before.itemIds.includes(id));
  const removed = before.itemIds.filter((id) => !input.itemIds.includes(id));
  await recordAudit(tx, ctx, {
    action: "menu.updated",
    targetType: "menu",
    targetId: menuId,
    metadata: {
      before: auditSummary({ ...before, schedules: before.windows }),
      after: inputSummary(input),
      itemsAdded: added,
      itemsRemoved: removed,
    },
  });
  await emitChanged(tx, ctx, menuId, "updated");
  return res.version;
}

export async function deleteMenu(
  tx: Tx,
  ctx: StaffContext,
  menuId: string,
  version: number,
): Promise<void> {
  const before = await lockMenu(tx, ctx.locationId, menuId);
  if (before.version !== version) throw versionConflict();
  // Schedules and assignments go with the menu (ON DELETE CASCADE). Items, orders and prices are untouched.
  await tx
    .deleteFrom("menus")
    .where("id", "=", menuId)
    .where("location_id", "=", ctx.locationId)
    .execute();
  await recordAudit(tx, ctx, {
    action: "menu.deleted",
    targetType: "menu",
    targetId: menuId,
    metadata: { before: auditSummary({ ...before, schedules: before.windows }) },
  });
  await emitChanged(tx, ctx, menuId, "deleted");
}

/**
 * Menus a NEW item joins: the explicit choice, or (when the client does not say) every active menu that follows
 * operating hours, i.e. the "all-day" style menus, so an item added from an older client stays orderable.
 */
export async function assignNewItem(
  tx: Tx,
  ctx: StaffContext,
  itemId: string,
  menuIds: readonly string[] | undefined,
): Promise<string[]> {
  let targets: string[];
  if (menuIds === undefined) {
    const rows = await tx
      .selectFrom("menus")
      .select("id")
      .where("location_id", "=", ctx.locationId)
      .where("is_active", "=", true)
      .where("availability_mode", "=", "operating_hours")
      .execute();
    targets = rows.map((r) => r.id);
  } else {
    targets = [...new Set(menuIds)];
    if (targets.length > 0) {
      const found = await tx
        .selectFrom("menus")
        .select("id")
        .where("location_id", "=", ctx.locationId)
        .where("id", "in", targets)
        .execute();
      if (found.length !== targets.length) throw new AppError(422, "invalid_menus", "Unknown menu");
    }
  }
  for (const menuId of targets) {
    const last = await tx
      .selectFrom("menu_item_assignments")
      .select((eb) => eb.fn.max("display_order").as("max"))
      .where("menu_id", "=", menuId)
      .executeTakeFirst();
    await tx
      .insertInto("menu_item_assignments")
      .values({
        tenant_id: ctx.tenantId,
        location_id: ctx.locationId,
        menu_id: menuId,
        menu_item_id: itemId,
        display_order: Math.min(100_000, (last?.max ?? -1) + 1),
      })
      .execute();
  }
  if (targets.length > 0) {
    await appendOutbox(tx, ctx.tenantId, ctx.locationId, {
      type: "menu.availability.changed",
      payload: { menuId: null, change: "updated" },
    });
  }
  return targets;
}
