/**
 * menus: categories, items, prices, availability, translations (ja required, en optional).
 * Prices here are authoritative inputs for orders; clients never send prices.
 *
 * Tax channel: Japanese consumption tax differs for eating in (10%) and takeout/delivery food (reduced 8%).
 * Each item has a dine-in rate and an optional takeout rate (defaults to the dine-in rate when not set).
 * PENDING partner/accountant approval of the per-item rates (docs/architecture/15-online-ordering.md).
 */
export type TaxChannel = "dine_in" | "takeout";
import type { Tx } from "../../infrastructure/database/db.js";
import type { ObjectStorage } from "../../infrastructure/storage/object-storage.js";
import { Errors } from "../../shared/errors/app-error.js";
import { type MenuImageView, toImageView } from "./images/index.js";
import {
  type OptionGroupView,
  getItemOptionGroups,
  setItemOptionGroups,
  toGroupDef,
} from "./options.js";
import type { OptionGroupDef } from "./domain/options.js";
import {
  type MenuTime,
  type ResolvedMenus,
  assertItemsOrderableAt,
  priceAt,
  resolveAvailableMenus,
} from "./scheduling/availability.js";

export type { MenuImageView } from "./images/index.js";
export {
  type PlanInput,
  type PlanView,
  createPlan,
  deletePlan,
  listPlans,
  updatePlan,
} from "./plans.js";
export {
  type OptionGroupAdminView,
  type OptionGroupInput,
  type OptionGroupView,
  type OptionView,
  MAX_OPTIONS_PER_GROUP,
  createOptionGroup,
  deleteOptionGroup,
  listOptionGroups,
  setOptionAvailability,
  updateOptionGroup,
} from "./options.js";
export {
  type ChosenOption,
  type OptionGroupDef,
  type OptionProblem,
  resolveOptions,
} from "./domain/options.js";
export {
  ALLERGEN_CODES,
  MENU_ITEM_TAG_CODES,
} from "../../infrastructure/database/migrations/2026120801_menu_options.js";
export {
  AVAILABILITY_MODES,
  MENU_TYPES,
  ORDERING_CONTEXTS,
  type AvailabilityMode,
  type MenuType,
  type OperatingWindow,
  type OrderingContext,
  type ScheduleWindow,
} from "./domain/availability.js";
export {
  type MenuTime,
  type ResolvedMenus,
  assertItemsOrderableAt,
  availableMenuIdsAt,
  resolveAvailableMenus,
} from "./scheduling/availability.js";
export {
  type MenuAdminView,
  type MenuInput,
  MAX_ITEMS_PER_MENU,
  assignNewItem,
  createMenu,
  deleteMenu,
  listMenus,
  updateMenu,
} from "./scheduling/admin.js";

export interface LocalizedText {
  ja: string;
  en: string | null;
}

export interface MenuItemView {
  id: string;
  categoryId: string;
  code: string | null;
  name: LocalizedText;
  description: { ja: string | null; en: string | null };
  priceYen: number;
  taxRateBp: number;
  taxRateId: string;
  takeoutTaxRateId: string | null;
  takeoutTaxRateBp: number;
  /** False = dine-in only: hidden from the online storefront, refused on takeout/delivery orders. */
  takeoutAvailable: boolean;
  isAvailable: boolean;
  isActive: boolean;
  sortOrder: number;
  version: number;
  /** Primary photo (delivery URLs + dimensions only), or null when the item has none (clients show a placeholder). */
  image: MenuImageView | null;
  /** Display tags (recommended / popular / new / spicy). */
  tags: string[];
  /** Allergen codes (Japanese labeling standard). */
  allergens: string[];
  /** Attached option groups in display order (customer views: active groups only). */
  optionGroups: OptionGroupView[];
}

export interface MenuCategoryView {
  id: string;
  name: LocalizedText;
  sortOrder: number;
  /** False = hidden from customers and the POS (admin still sees it). */
  isActive: boolean;
  items: MenuItemView[];
}

/**
 * Menu for a location. `publicView` returns only active categories/items (availability still shown).
 * This is the single read model behind admin menu management, the POS, the table QR menu and online ordering,
 * so every interface shows the same photo for an item.
 */
export async function getMenu(
  tx: Tx,
  locationId: string,
  opts: { publicView: boolean; storage: ObjectStorage },
): Promise<MenuCategoryView[]> {
  let catQuery = tx
    .selectFrom("menu_categories as c")
    .leftJoin("menu_category_translations as tja", (j) =>
      j.onRef("tja.category_id", "=", "c.id").on("tja.locale", "=", "ja"),
    )
    .leftJoin("menu_category_translations as ten", (j) =>
      j.onRef("ten.category_id", "=", "c.id").on("ten.locale", "=", "en"),
    )
    .select(["c.id", "c.sort_order", "c.is_active", "tja.name as name_ja", "ten.name as name_en"])
    .where("c.location_id", "=", locationId)
    .where("c.deleted_at", "is", null);
  if (opts.publicView) catQuery = catQuery.where("c.is_active", "=", true);
  const categories = await catQuery.orderBy("c.sort_order").orderBy("c.id").execute();

  let itemQuery = tx
    .selectFrom("menu_items as i")
    .innerJoin("tax_rates as tr", "tr.id", "i.tax_rate_id")
    .leftJoin("tax_rates as ttr", "ttr.id", "i.takeout_tax_rate_id")
    .leftJoin("menu_item_translations as tja", (j) =>
      j.onRef("tja.menu_item_id", "=", "i.id").on("tja.locale", "=", "ja"),
    )
    .leftJoin("menu_item_translations as ten", (j) =>
      j.onRef("ten.menu_item_id", "=", "i.id").on("ten.locale", "=", "en"),
    )
    .leftJoin("menu_item_images as img", (j) =>
      j.onRef("img.menu_item_id", "=", "i.id").on("img.status", "=", "active"),
    )
    .select([
      "i.id",
      "i.category_id",
      "i.tax_rate_id",
      "i.takeout_tax_rate_id",
      "ttr.rate_bp as takeout_rate_bp",
      "i.code",
      "i.price_yen",
      "i.is_available",
      "i.is_active",
      "i.takeout_available",
      "i.sort_order",
      "i.version",
      "i.tags",
      "i.allergens",
      "tr.rate_bp",
      "tja.name as name_ja",
      "tja.description as desc_ja",
      "ten.name as name_en",
      "ten.description as desc_en",
      "img.storage_key as img_key",
      "img.thumb_storage_key as img_thumb_key",
      "img.width as img_width",
      "img.height as img_height",
      "img.thumb_width as img_thumb_width",
      "img.thumb_height as img_thumb_height",
    ])
    .where("i.location_id", "=", locationId)
    .where("i.deleted_at", "is", null);
  if (opts.publicView) itemQuery = itemQuery.where("i.is_active", "=", true);
  const items = await itemQuery.orderBy("i.sort_order").orderBy("i.id").execute();
  const optionGroups = await getItemOptionGroups(
    tx,
    locationId,
    items.map((i) => i.id),
    { activeOnly: opts.publicView },
  );

  const byCategory = new Map<string, MenuItemView[]>();
  for (const i of items) {
    const view: MenuItemView = {
      id: i.id,
      categoryId: i.category_id,
      code: i.code,
      name: { ja: i.name_ja ?? "", en: i.name_en },
      description: { ja: i.desc_ja, en: i.desc_en },
      priceYen: i.price_yen,
      taxRateBp: i.rate_bp,
      taxRateId: i.tax_rate_id,
      takeoutTaxRateId: i.takeout_tax_rate_id,
      takeoutTaxRateBp: i.takeout_rate_bp ?? i.rate_bp,
      takeoutAvailable: i.takeout_available,
      isAvailable: i.is_available,
      isActive: i.is_active,
      sortOrder: i.sort_order,
      version: i.version,
      image:
        i.img_key && i.img_thumb_key
          ? toImageView(opts.storage, {
              storage_key: i.img_key,
              thumb_storage_key: i.img_thumb_key,
              width: i.img_width ?? 0,
              height: i.img_height ?? 0,
              thumb_width: i.img_thumb_width ?? 0,
              thumb_height: i.img_thumb_height ?? 0,
            })
          : null,
      tags: i.tags,
      allergens: i.allergens,
      optionGroups: optionGroups.get(i.id) ?? [],
    };
    const list = byCategory.get(i.category_id) ?? [];
    list.push(view);
    byCategory.set(i.category_id, list);
  }
  return categories.map((c) => ({
    id: c.id,
    name: { ja: c.name_ja ?? "", en: c.name_en },
    sortOrder: c.sort_order,
    isActive: c.is_active,
    items: byCategory.get(c.id) ?? [],
  }));
}

/**
 * The customer-facing shape of an item (table QR and online storefront): no tax ids, codes, versions or admin-only
 * flags. Option groups here are already active-only (public read model).
 */
export function toPublicMenuItem(i: MenuItemView) {
  return {
    id: i.id,
    name: i.name,
    description: i.description,
    priceYen: i.priceYen,
    isAvailable: i.isAvailable,
    image: i.image,
    tags: i.tags,
    allergens: i.allergens,
    optionGroups: i.optionGroups.map((g) => ({
      id: g.id,
      name: g.name,
      minSelect: g.minSelect,
      maxSelect: g.maxSelect,
      isRequired: g.isRequired,
      options: g.options.map((o) => ({
        id: o.id,
        name: o.name,
        priceDeltaYen: o.priceDeltaYen,
        isDefault: o.isDefault,
        isAvailable: o.isAvailable,
      })),
    })),
  };
}

export interface OrderableItem {
  id: string;
  nameJa: string;
  nameEn: string | null;
  /** Item price now (time-of-day pricing applied), BEFORE options. */
  priceYen: number;
  taxRateBp: number;
  /** Active option groups (rules engine input; `resolveOptions`). */
  optionGroups: OptionGroupDef[];
}

/**
 * Loads items for an order at their CURRENT server-side price and the tax rate of the channel
 * (dine-in or takeout/delivery). Throws if any id is unknown, inactive, unavailable, belongs to another location,
 * or is not on a menu that is available at the authoritative service time `at` (menu schedules).
 */
export async function getOrderableItems(
  tx: Tx,
  locationId: string,
  ids: readonly string[],
  channel: TaxChannel,
  at: MenuTime,
): Promise<Map<string, OrderableItem>> {
  const unique = [...new Set(ids)];
  const rows = await tx
    .selectFrom("menu_items as i")
    .innerJoin("menu_categories as c", "c.id", "i.category_id")
    .innerJoin("tax_rates as tr", "tr.id", "i.tax_rate_id")
    .leftJoin("tax_rates as ttr", "ttr.id", "i.takeout_tax_rate_id")
    .leftJoin("menu_item_translations as tja", (j) =>
      j.onRef("tja.menu_item_id", "=", "i.id").on("tja.locale", "=", "ja"),
    )
    .leftJoin("menu_item_translations as ten", (j) =>
      j.onRef("ten.menu_item_id", "=", "i.id").on("ten.locale", "=", "en"),
    )
    .select([
      "i.id",
      "i.price_yen",
      "ttr.rate_bp as takeout_rate_bp",
      "i.is_available",
      "i.is_active",
      "i.takeout_available",
      "c.is_active as category_active",
      "tr.rate_bp",
      "tja.name as name_ja",
      "ten.name as name_en",
    ])
    .where("i.location_id", "=", locationId)
    .where("i.id", "in", unique)
    .where("i.deleted_at", "is", null)
    .execute();
  const map = new Map<string, OrderableItem>();
  for (const r of rows) {
    if (!r.is_active || !r.category_active) continue;
    if (!r.is_available)
      throw Errors.unprocessable("item_unavailable", "An item is sold out", { menuItemId: r.id });
    if (channel === "takeout" && !r.takeout_available)
      throw Errors.unprocessable("item_not_for_takeout", "An item is dine-in only", {
        menuItemId: r.id,
      });
    map.set(r.id, {
      id: r.id,
      nameJa: r.name_ja ?? "",
      nameEn: r.name_en,
      priceYen: r.price_yen,
      taxRateBp: channel === "takeout" ? (r.takeout_rate_bp ?? r.rate_bp) : r.rate_bp,
      optionGroups: [],
    });
  }
  const missing = unique.filter((id) => !map.has(id));
  if (missing.length > 0)
    throw Errors.unprocessable("item_not_found", "Unknown menu item", { menuItemIds: missing });
  // Time-of-day pricing: charge the item's price on the menus available at the service time.
  const resolved = await assertItemsOrderableAt(tx, locationId, unique, at);
  for (const item of map.values()) item.priceYen = priceAt(resolved, item.id, item.priceYen);
  const groups = await getItemOptionGroups(tx, locationId, unique, { activeOnly: true });
  for (const item of map.values()) item.optionGroups = (groups.get(item.id) ?? []).map(toGroupDef);
  return map;
}

export interface MenuAvailabilityView {
  context: MenuTime["context"];
  /** The server-decided time this menu is resolved for (now, or the chosen pickup slot). */
  serviceTime: string;
  timeZone: string;
  /** When the set of available menus next changes: clients refresh then (null = no change within a week). */
  nextChangeAt: string | null;
  /** True when the store is closed and the menu is shown for browsing only (nothing can be ordered now). */
  browseOnly: boolean;
  menus: {
    id: string;
    name: LocalizedText;
    description: { ja: string | null; en: string | null };
    menuType: ResolvedMenus["menus"][number]["menuType"];
    isAvailable: boolean;
    availableUntil: string | null;
    nextAvailableAt: string | null;
    /** Items of this menu in menu order. Empty for a menu that is not available (unless browse-only). */
    itemIds: string[];
  }[];
}

export function toAvailabilityView(
  resolved: ResolvedMenus,
  opts: { browseOnly?: boolean; withTransitions?: boolean } = {},
): MenuAvailabilityView {
  const browseOnly = opts.browseOnly ?? false;
  return {
    context: resolved.context,
    serviceTime: resolved.serviceTime.toISOString(),
    timeZone: resolved.timeZone,
    nextChangeAt:
      opts.withTransitions === false ? null : (resolved.nextChangeAt?.toISOString() ?? null),
    browseOnly,
    menus: resolved.menus.map((m) => ({
      id: m.id,
      name: m.name,
      description: m.description,
      menuType: m.menuType,
      isAvailable: m.isAvailable,
      availableUntil: m.availableUntil?.toISOString() ?? null,
      nextAvailableAt: m.nextAvailableAt?.toISOString() ?? null,
      itemIds: m.isAvailable || browseOnly ? m.itemIds : [],
    })),
  };
}

/**
 * The orderable menu at a service time: the same read model as `getMenu(publicView)`, reduced to items on a menu
 * that is available then (or, `browseOnly`, on any active menu), empty categories dropped. Shared by the table QR
 * menu, the POS and the online storefront, so every channel shows exactly what the server will accept.
 */
export async function getAvailableMenu(
  tx: Tx,
  locationId: string,
  opts: {
    time: MenuTime;
    storage: ObjectStorage;
    browseOnly?: boolean;
    withTransitions?: boolean;
  },
): Promise<{ categories: MenuCategoryView[]; availability: MenuAvailabilityView }> {
  const [categories, resolved] = await Promise.all([
    getMenu(tx, locationId, { publicView: true, storage: opts.storage }),
    resolveAvailableMenus(tx, locationId, opts.time),
  ]);
  const visible = opts.browseOnly
    ? new Set(resolved.menus.flatMap((m) => m.itemIds))
    : new Set(resolved.availableItemMenus.keys());
  // Online pickup / delivery never shows dine-in-only dishes.
  const online = opts.time.context === "ONLINE_PICKUP" || opts.time.context === "ONLINE_DELIVERY";
  return {
    categories: categories
      .map((c) => ({
        ...c,
        // Show the price the server will charge now (time-of-day pricing); browse-only shows normal prices.
        items: c.items
          .filter((i) => visible.has(i.id) && (!online || i.takeoutAvailable))
          .map((i) =>
            opts.browseOnly ? i : { ...i, priceYen: priceAt(resolved, i.id, i.priceYen) },
          ),
      }))
      .filter((c) => c.items.length > 0),
    availability: toAvailabilityView(resolved, {
      browseOnly: opts.browseOnly ?? false,
      withTransitions: opts.withTransitions ?? true,
    }),
  };
}

export async function setItemAvailability(
  tx: Tx,
  locationId: string,
  itemId: string,
  isAvailable: boolean,
): Promise<void> {
  const res = await tx
    .updateTable("menu_items")
    .set((eb) => ({
      is_available: isAvailable,
      version: eb("version", "+", 1),
      updated_at: new Date(),
    }))
    .where("id", "=", itemId)
    .where("location_id", "=", locationId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (res.numUpdatedRows === 0n) throw Errors.notFound("menu item");
}

export interface MenuItemInput {
  categoryId: string;
  code?: string | null | undefined;
  priceYen: number;
  taxRateId: string;
  takeoutTaxRateId?: string | null | undefined;
  /** False = dine-in only. Omitted: true on create, unchanged on update. */
  takeoutAvailable?: boolean | undefined;
  nameJa: string;
  nameEn?: string | null | undefined;
  descriptionJa?: string | null | undefined;
  descriptionEn?: string | null | undefined;
  sortOrder?: number | undefined;
  tags?: readonly string[] | undefined;
  allergens?: readonly string[] | undefined;
  /** Ordered option groups to attach. Omitted on update = unchanged. */
  optionGroupIds?: readonly string[] | undefined;
}

export async function createMenuItem(
  tx: Tx,
  tenantId: string,
  locationId: string,
  input: MenuItemInput,
): Promise<string> {
  await assertCategoryAndTax(tx, locationId, input.categoryId, input.taxRateId);
  if (input.takeoutTaxRateId) await assertTaxRate(tx, locationId, input.takeoutTaxRateId);
  const item = await tx
    .insertInto("menu_items")
    .values({
      tenant_id: tenantId,
      location_id: locationId,
      category_id: input.categoryId,
      code: input.code ?? null,
      price_yen: input.priceYen,
      tax_rate_id: input.taxRateId,
      takeout_tax_rate_id: input.takeoutTaxRateId ?? null,
      takeout_available: input.takeoutAvailable ?? true,
      sort_order: input.sortOrder ?? (await nextItemSortOrder(tx, input.categoryId)),
      tags: [...new Set(input.tags ?? [])],
      allergens: [...new Set(input.allergens ?? [])],
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await upsertItemTranslations(tx, tenantId, item.id, input);
  if (input.optionGroupIds?.length)
    await setItemOptionGroups(tx, tenantId, locationId, item.id, input.optionGroupIds);
  return item.id;
}

export async function updateMenuItem(
  tx: Tx,
  tenantId: string,
  locationId: string,
  itemId: string,
  version: number,
  input: MenuItemInput & { isActive?: boolean | undefined },
): Promise<void> {
  // Branch scope first: another branch's item is "not found", not a version conflict.
  const own = await tx
    .selectFrom("menu_items")
    .select("id")
    .where("id", "=", itemId)
    .where("location_id", "=", locationId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!own) throw Errors.notFound("menu item");
  await assertCategoryAndTax(tx, locationId, input.categoryId, input.taxRateId);
  if (input.takeoutTaxRateId) await assertTaxRate(tx, locationId, input.takeoutTaxRateId);
  const res = await tx
    .updateTable("menu_items")
    .set((eb) => ({
      category_id: input.categoryId,
      code: input.code ?? null,
      price_yen: input.priceYen,
      tax_rate_id: input.taxRateId,
      ...(input.takeoutTaxRateId === undefined
        ? {}
        : { takeout_tax_rate_id: input.takeoutTaxRateId }),
      ...(input.takeoutAvailable === undefined
        ? {}
        : { takeout_available: input.takeoutAvailable }),
      ...(input.sortOrder === undefined ? {} : { sort_order: input.sortOrder }),
      ...(input.tags === undefined ? {} : { tags: [...new Set(input.tags)] }),
      ...(input.allergens === undefined ? {} : { allergens: [...new Set(input.allergens)] }),
      ...(input.isActive === undefined ? {} : { is_active: input.isActive }),
      version: eb("version", "+", 1),
      updated_at: new Date(),
    }))
    .where("id", "=", itemId)
    .where("location_id", "=", locationId)
    .where("version", "=", version)
    .executeTakeFirst();
  if (res.numUpdatedRows === 0n)
    throw Errors.conflict("version_conflict", "Menu item was changed by someone else");
  await upsertItemTranslations(tx, tenantId, itemId, input);
  if (input.optionGroupIds !== undefined)
    await setItemOptionGroups(tx, tenantId, locationId, itemId, input.optionGroupIds);
}

/**
 * Deletes a dish. One that no order and no photo record refers to is removed outright. One with history is kept
 * only as a reference for past receipts and sales: marked deleted (and inactive, sold out, code freed), its photo
 * retired, and taken off every menu, plan, option link and storefront pick, so no screen shows it again.
 * Returns how it was deleted.
 */
export async function deleteMenuItem(
  tx: Tx,
  locationId: string,
  itemId: string,
  version: number,
): Promise<"removed" | "kept_for_history"> {
  const row = await tx
    .selectFrom("menu_items as m")
    .select([
      "m.id",
      "m.version",
      (eb) =>
        eb
          .or([
            eb.exists(
              eb
                .selectFrom("order_items as oi")
                .select("oi.id")
                .whereRef("oi.menu_item_id", "=", "m.id"),
            ),
            eb.exists(
              eb
                .selectFrom("menu_item_images as img")
                .select("img.id")
                .whereRef("img.menu_item_id", "=", "m.id"),
            ),
          ])
          .as("has_history"),
    ])
    .where("m.id", "=", itemId)
    .where("m.location_id", "=", locationId)
    .where("m.deleted_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw Errors.notFound("menu item");
  if (row.version !== version)
    throw Errors.conflict("version_conflict", "Menu item was changed by someone else");

  // Off every menu, plan, option link and storefront pick (cascades cover some of these on a hard delete only).
  await tx.deleteFrom("menu_item_assignments").where("menu_item_id", "=", itemId).execute();
  await tx.deleteFrom("menu_plan_items").where("menu_item_id", "=", itemId).execute();
  await tx.deleteFrom("menu_item_option_groups").where("menu_item_id", "=", itemId).execute();
  await tx.deleteFrom("storefront_featured_items").where("menu_item_id", "=", itemId).execute();

  if (!row.has_history) {
    await tx.deleteFrom("menu_item_translations").where("menu_item_id", "=", itemId).execute();
    await tx.deleteFrom("menu_items").where("id", "=", itemId).execute();
    return "removed";
  }
  await tx
    .updateTable("menu_items")
    .set((eb) => ({
      deleted_at: new Date(),
      is_active: false,
      is_available: false,
      code: null,
      version: eb("version", "+", 1),
      updated_at: new Date(),
    }))
    .where("id", "=", itemId)
    .execute();
  // The image sweeper removes the stored files of retired photos.
  await tx
    .updateTable("menu_item_images")
    .set({ status: "retired", retired_at: new Date() })
    .where("menu_item_id", "=", itemId)
    .where("status", "=", "active")
    .execute();
  return "kept_for_history";
}

/** New items go to the end of their category unless a position is given. */
async function nextItemSortOrder(tx: Tx, categoryId: string): Promise<number> {
  const row = await tx
    .selectFrom("menu_items")
    .select((eb) => eb.fn.max<number | null>("sort_order").as("max"))
    .where("category_id", "=", categoryId)
    .executeTakeFirst();
  return row?.max == null ? 0 : Math.min(100_000, row.max + 1);
}

export async function createCategory(
  tx: Tx,
  tenantId: string,
  locationId: string,
  input: { nameJa: string; nameEn?: string | null | undefined; sortOrder?: number | undefined },
): Promise<string> {
  const cat = await tx
    .insertInto("menu_categories")
    .values({
      tenant_id: tenantId,
      location_id: locationId,
      sort_order: input.sortOrder ?? (await nextCategorySortOrder(tx, locationId)),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await tx
    .insertInto("menu_category_translations")
    .values({ tenant_id: tenantId, category_id: cat.id, locale: "ja", name: input.nameJa })
    .execute();
  if (input.nameEn) {
    await tx
      .insertInto("menu_category_translations")
      .values({ tenant_id: tenantId, category_id: cat.id, locale: "en", name: input.nameEn })
      .execute();
  }
  return cat.id;
}

export interface CategoryInput {
  nameJa: string;
  nameEn?: string | null | undefined;
  isActive?: boolean | undefined;
}

/** Renames a category and/or shows or hides it (hidden: not on the POS, table QR or online menus). */
export async function updateCategory(
  tx: Tx,
  tenantId: string,
  locationId: string,
  categoryId: string,
  input: CategoryInput,
): Promise<void> {
  const res = await tx
    .updateTable("menu_categories")
    .set(input.isActive === undefined ? { id: categoryId } : { is_active: input.isActive })
    .where("id", "=", categoryId)
    .where("location_id", "=", locationId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (res.numUpdatedRows === 0n) throw Errors.notFound("menu category");
  const rows: { locale: "ja" | "en"; name: string }[] = [{ locale: "ja", name: input.nameJa }];
  if (input.nameEn) rows.push({ locale: "en", name: input.nameEn });
  for (const r of rows) {
    await tx
      .insertInto("menu_category_translations")
      .values({ tenant_id: tenantId, category_id: categoryId, ...r })
      .onConflict((oc) => oc.columns(["category_id", "locale"]).doUpdateSet({ name: r.name }))
      .execute();
  }
  if (!input.nameEn) {
    await tx
      .deleteFrom("menu_category_translations")
      .where("category_id", "=", categoryId)
      .where("locale", "=", "en")
      .execute();
  }
}

/**
 * Deletes an EMPTY category (no live dishes): move or delete its dishes first, or hide the category instead. When
 * deleted dishes (kept for order history) still point at it, the category is marked deleted rather than removed.
 */
export async function deleteCategory(
  tx: Tx,
  locationId: string,
  categoryId: string,
): Promise<void> {
  const own = await tx
    .selectFrom("menu_categories")
    .select("id")
    .where("id", "=", categoryId)
    .where("location_id", "=", locationId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!own) throw Errors.notFound("menu category");
  const item = await tx
    .selectFrom("menu_items")
    .select("id")
    .where("category_id", "=", categoryId)
    .where("deleted_at", "is", null)
    .limit(1)
    .executeTakeFirst();
  if (item)
    throw Errors.conflict(
      "category_not_empty",
      "Move or remove the items of this category before deleting it",
    );
  const history = await tx
    .selectFrom("menu_items")
    .select("id")
    .where("category_id", "=", categoryId)
    .limit(1)
    .executeTakeFirst();
  if (history) {
    await tx
      .updateTable("menu_categories")
      .set({ deleted_at: new Date(), is_active: false })
      .where("id", "=", categoryId)
      .execute();
    return;
  }
  await tx.deleteFrom("menu_category_translations").where("category_id", "=", categoryId).execute();
  await tx.deleteFrom("menu_categories").where("id", "=", categoryId).execute();
}

/** Drag-to-reorder: `ids` must be exactly the branch's categories, in the new order. */
export async function reorderCategories(
  tx: Tx,
  locationId: string,
  ids: readonly string[],
): Promise<void> {
  const rows = await tx
    .selectFrom("menu_categories")
    .select("id")
    .where("location_id", "=", locationId)
    .where("deleted_at", "is", null)
    .execute();
  assertSameSet(
    rows.map((r) => r.id),
    ids,
    "categoryIds",
  );
  for (const [index, id] of ids.entries()) {
    await tx
      .updateTable("menu_categories")
      .set({ sort_order: index })
      .where("id", "=", id)
      .execute();
  }
}

/** Drag-to-reorder within one category: `ids` must be exactly that category's items, in the new order. */
export async function reorderItems(
  tx: Tx,
  locationId: string,
  categoryId: string,
  ids: readonly string[],
): Promise<void> {
  const rows = await tx
    .selectFrom("menu_items")
    .select("id")
    .where("location_id", "=", locationId)
    .where("category_id", "=", categoryId)
    .where("deleted_at", "is", null)
    .execute();
  if (rows.length === 0 && ids.length > 0) throw Errors.notFound("menu category");
  assertSameSet(
    rows.map((r) => r.id),
    ids,
    "itemIds",
  );
  for (const [index, id] of ids.entries()) {
    // Position only: not a content change, so the item's version (edit concurrency) is left alone.
    await tx.updateTable("menu_items").set({ sort_order: index }).where("id", "=", id).execute();
  }
}

function assertSameSet(actual: readonly string[], given: readonly string[], field: string): void {
  const a = new Set(actual);
  if (
    given.length !== a.size ||
    new Set(given).size !== given.length ||
    given.some((id) => !a.has(id))
  )
    throw Errors.validation({ [field]: "must list every entry exactly once" });
}

async function assertCategoryAndTax(
  tx: Tx,
  locationId: string,
  categoryId: string,
  taxRateId: string,
): Promise<void> {
  const [cat, tax] = await Promise.all([
    tx
      .selectFrom("menu_categories")
      .select("id")
      .where("id", "=", categoryId)
      .where("location_id", "=", locationId)
      .where("deleted_at", "is", null)
      .executeTakeFirst(),
    tx
      .selectFrom("tax_rates")
      .select("id")
      .where("id", "=", taxRateId)
      .where("location_id", "=", locationId)
      .executeTakeFirst(),
  ]);
  if (!cat)
    throw Errors.unprocessable("invalid_category", "Category does not belong to this location");
  if (!tax)
    throw Errors.unprocessable("invalid_tax_rate", "Tax rate does not belong to this location");
}

async function assertTaxRate(tx: Tx, locationId: string, taxRateId: string): Promise<void> {
  const tax = await tx
    .selectFrom("tax_rates")
    .select("id")
    .where("id", "=", taxRateId)
    .where("location_id", "=", locationId)
    .executeTakeFirst();
  if (!tax)
    throw Errors.unprocessable("invalid_tax_rate", "Tax rate does not belong to this location");
}

async function upsertItemTranslations(
  tx: Tx,
  tenantId: string,
  itemId: string,
  input: MenuItemInput,
): Promise<void> {
  const rows: { locale: "ja" | "en"; name: string; description: string | null }[] = [
    { locale: "ja", name: input.nameJa, description: input.descriptionJa ?? null },
  ];
  if (input.nameEn)
    rows.push({ locale: "en", name: input.nameEn, description: input.descriptionEn ?? null });
  for (const r of rows) {
    await tx
      .insertInto("menu_item_translations")
      .values({ tenant_id: tenantId, menu_item_id: itemId, ...r })
      .onConflict((oc) =>
        oc
          .columns(["menu_item_id", "locale"])
          .doUpdateSet({ name: r.name, description: r.description }),
      )
      .execute();
  }
  if (!input.nameEn) {
    await tx
      .deleteFrom("menu_item_translations")
      .where("menu_item_id", "=", itemId)
      .where("locale", "=", "en")
      .execute();
  }
}

async function nextCategorySortOrder(tx: Tx, locationId: string): Promise<number> {
  const row = await tx
    .selectFrom("menu_categories")
    .select((eb) => eb.fn.max<number | null>("sort_order").as("max"))
    .where("location_id", "=", locationId)
    .executeTakeFirst();
  return row?.max == null ? 0 : row.max + 1;
}
