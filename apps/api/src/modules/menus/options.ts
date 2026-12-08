/**
 * Reusable option groups (Restaurant Admin) and their read model.
 *
 * A group is edited as a whole (name, rule, the full ordered option list) with optimistic concurrency (`version`).
 * Options keep their id while they stay in the list, so carts that already reference an option survive unrelated
 * edits; removed options disappear (past orders are unaffected: they hold a snapshot, not a reference).
 */
import type { Tx } from "../../infrastructure/database/db.js";
import { Errors } from "../../shared/errors/app-error.js";
import { type OptionGroupDef, validateGroupRules } from "./domain/options.js";

export const MAX_OPTION_GROUPS_PER_ITEM = 10;
export const MAX_OPTIONS_PER_GROUP = 30;

export interface LocalizedName {
  ja: string;
  en: string | null;
}

export interface OptionView {
  id: string;
  name: LocalizedName;
  priceDeltaYen: number;
  isDefault: boolean;
  isAvailable: boolean;
  sortOrder: number;
}

export interface OptionGroupView {
  id: string;
  name: LocalizedName;
  minSelect: number;
  maxSelect: number;
  /** Derived: min_select >= 1. */
  isRequired: boolean;
  isActive: boolean;
  sortOrder: number;
  options: OptionView[];
}

export interface OptionGroupAdminView extends OptionGroupView {
  version: number;
  /** Items this group is attached to. */
  itemIds: string[];
}

export interface OptionInput {
  /** Existing option id to keep (and update); omitted = new option. */
  id?: string | undefined;
  nameJa: string;
  nameEn?: string | null | undefined;
  priceDeltaYen: number;
  isDefault?: boolean | undefined;
  isAvailable?: boolean | undefined;
}

export interface OptionGroupInput {
  nameJa: string;
  nameEn?: string | null | undefined;
  minSelect: number;
  maxSelect: number;
  isActive?: boolean | undefined;
  sortOrder?: number | undefined;
  options: OptionInput[];
}

async function loadGroups(
  tx: Tx,
  locationId: string,
  groupIds: readonly string[] | null,
  activeOnly: boolean,
): Promise<OptionGroupView[]> {
  let q = tx
    .selectFrom("menu_option_groups")
    .select([
      "id",
      "name_ja",
      "name_en",
      "min_select",
      "max_select",
      "is_active",
      "sort_order",
      "version",
    ])
    .where("location_id", "=", locationId);
  if (groupIds) {
    if (groupIds.length === 0) return [];
    q = q.where("id", "in", [...groupIds]);
  }
  if (activeOnly) q = q.where("is_active", "=", true);
  const groups = await q.orderBy("sort_order").orderBy("id").execute();
  if (groups.length === 0) return [];
  const options = await tx
    .selectFrom("menu_options")
    .select([
      "id",
      "group_id",
      "name_ja",
      "name_en",
      "price_delta_yen",
      "is_default",
      "is_available",
      "sort_order",
    ])
    .where(
      "group_id",
      "in",
      groups.map((g) => g.id),
    )
    .orderBy("sort_order")
    .orderBy("id")
    .execute();
  return groups.map((g) => ({
    id: g.id,
    name: { ja: g.name_ja, en: g.name_en },
    minSelect: g.min_select,
    maxSelect: g.max_select,
    isRequired: g.min_select >= 1,
    isActive: g.is_active,
    sortOrder: g.sort_order,
    options: options
      .filter((o) => o.group_id === g.id)
      .map((o) => ({
        id: o.id,
        name: { ja: o.name_ja, en: o.name_en },
        priceDeltaYen: o.price_delta_yen,
        isDefault: o.is_default,
        isAvailable: o.is_available,
        sortOrder: o.sort_order,
      })),
  }));
}

/**
 * Option groups of many items, in each item's attachment order. `activeOnly` (customer/ordering views) drops
 * deactivated groups: a hidden group is neither shown nor required.
 */
export async function getItemOptionGroups(
  tx: Tx,
  locationId: string,
  itemIds: readonly string[],
  opts: { activeOnly: boolean },
): Promise<Map<string, OptionGroupView[]>> {
  const result = new Map<string, OptionGroupView[]>();
  if (itemIds.length === 0) return result;
  const links = await tx
    .selectFrom("menu_item_option_groups")
    .select(["menu_item_id", "group_id", "sort_order"])
    .where("location_id", "=", locationId)
    .where("menu_item_id", "in", [...new Set(itemIds)])
    .orderBy("sort_order")
    .orderBy("group_id")
    .execute();
  if (links.length === 0) return result;
  const groups = await loadGroups(
    tx,
    locationId,
    [...new Set(links.map((l) => l.group_id))],
    opts.activeOnly,
  );
  const byId = new Map(groups.map((g) => [g.id, g]));
  for (const l of links) {
    const g = byId.get(l.group_id);
    if (!g) continue;
    const list = result.get(l.menu_item_id) ?? [];
    list.push(g);
    result.set(l.menu_item_id, list);
  }
  return result;
}

/** Ordering view of a group (rules engine input). */
export function toGroupDef(g: OptionGroupView): OptionGroupDef {
  return {
    id: g.id,
    nameJa: g.name.ja,
    nameEn: g.name.en,
    minSelect: g.minSelect,
    maxSelect: g.maxSelect,
    options: g.options.map((o) => ({
      id: o.id,
      nameJa: o.name.ja,
      nameEn: o.name.en,
      priceDeltaYen: o.priceDeltaYen,
      isAvailable: o.isAvailable,
    })),
  };
}

export async function listOptionGroups(
  tx: Tx,
  locationId: string,
): Promise<OptionGroupAdminView[]> {
  const groups = await loadGroups(tx, locationId, null, false);
  if (groups.length === 0) return [];
  const [versions, links] = await Promise.all([
    tx
      .selectFrom("menu_option_groups")
      .select(["id", "version"])
      .where("location_id", "=", locationId)
      .execute(),
    tx
      .selectFrom("menu_item_option_groups")
      .select(["group_id", "menu_item_id"])
      .where("location_id", "=", locationId)
      .execute(),
  ]);
  const version = new Map(versions.map((v) => [v.id, v.version]));
  return groups.map((g) => ({
    ...g,
    version: version.get(g.id) ?? 1,
    itemIds: links.filter((l) => l.group_id === g.id).map((l) => l.menu_item_id),
  }));
}

function assertGroupInput(input: OptionGroupInput): void {
  const errors = validateGroupRules({
    minSelect: input.minSelect,
    maxSelect: input.maxSelect,
    optionCount: input.options.length,
    defaultCount: input.options.filter((o) => o.isDefault).length,
  });
  const names = input.options.map((o) => o.nameJa.trim().toLowerCase());
  if (new Set(names).size !== names.length) errors["options"] = "option names must be unique";
  const ids = input.options.flatMap((o) => (o.id ? [o.id] : []));
  if (new Set(ids).size !== ids.length) errors["options"] = "duplicate option id";
  if (Object.keys(errors).length > 0) throw Errors.validation(errors);
}

async function writeOptions(
  tx: Tx,
  tenantId: string,
  locationId: string,
  groupId: string,
  options: readonly OptionInput[],
): Promise<void> {
  const existing = await tx
    .selectFrom("menu_options")
    .select("id")
    .where("group_id", "=", groupId)
    .execute();
  const existingIds = new Set(existing.map((e) => e.id));
  for (const o of options) {
    if (o.id && !existingIds.has(o.id))
      throw Errors.validation({ options: "unknown option id for this group" });
  }
  const keep = new Set(options.flatMap((o) => (o.id ? [o.id] : [])));
  const removed = [...existingIds].filter((id) => !keep.has(id));
  if (removed.length > 0) await tx.deleteFrom("menu_options").where("id", "in", removed).execute();
  for (const [index, o] of options.entries()) {
    const values = {
      name_ja: o.nameJa.trim(),
      name_en: o.nameEn?.trim() || null,
      price_delta_yen: o.priceDeltaYen,
      is_default: o.isDefault ?? false,
      is_available: o.isAvailable ?? true,
      sort_order: index,
    };
    if (o.id) {
      await tx.updateTable("menu_options").set(values).where("id", "=", o.id).execute();
    } else {
      await tx
        .insertInto("menu_options")
        .values({ tenant_id: tenantId, location_id: locationId, group_id: groupId, ...values })
        .execute();
    }
  }
}

export async function createOptionGroup(
  tx: Tx,
  tenantId: string,
  locationId: string,
  input: OptionGroupInput,
): Promise<string> {
  assertGroupInput(input);
  const group = await tx
    .insertInto("menu_option_groups")
    .values({
      tenant_id: tenantId,
      location_id: locationId,
      name_ja: input.nameJa.trim(),
      name_en: input.nameEn?.trim() || null,
      min_select: input.minSelect,
      max_select: input.maxSelect,
      is_active: input.isActive ?? true,
      sort_order: input.sortOrder ?? 0,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await writeOptions(tx, tenantId, locationId, group.id, input.options);
  return group.id;
}

export async function updateOptionGroup(
  tx: Tx,
  tenantId: string,
  locationId: string,
  groupId: string,
  version: number,
  input: OptionGroupInput,
): Promise<void> {
  assertGroupInput(input);
  const own = await tx
    .selectFrom("menu_option_groups")
    .select("id")
    .where("id", "=", groupId)
    .where("location_id", "=", locationId)
    .executeTakeFirst();
  if (!own) throw Errors.notFound("option group");
  const res = await tx
    .updateTable("menu_option_groups")
    .set((eb) => ({
      name_ja: input.nameJa.trim(),
      name_en: input.nameEn?.trim() || null,
      min_select: input.minSelect,
      max_select: input.maxSelect,
      ...(input.isActive === undefined ? {} : { is_active: input.isActive }),
      ...(input.sortOrder === undefined ? {} : { sort_order: input.sortOrder }),
      version: eb("version", "+", 1),
      updated_at: new Date(),
    }))
    .where("id", "=", groupId)
    .where("location_id", "=", locationId)
    .where("version", "=", version)
    .executeTakeFirst();
  if (res.numUpdatedRows === 0n)
    throw Errors.conflict("version_conflict", "Option group was changed by someone else");
  await writeOptions(tx, tenantId, locationId, groupId, input.options);
}

export async function deleteOptionGroup(
  tx: Tx,
  locationId: string,
  groupId: string,
  version: number,
): Promise<void> {
  const own = await tx
    .selectFrom("menu_option_groups")
    .select("version")
    .where("id", "=", groupId)
    .where("location_id", "=", locationId)
    .executeTakeFirst();
  if (!own) throw Errors.notFound("option group");
  if (own.version !== version)
    throw Errors.conflict("version_conflict", "Option group was changed by someone else");
  // Item attachments and options cascade; past orders keep their snapshots.
  await tx.deleteFrom("menu_option_groups").where("id", "=", groupId).execute();
}

/** Toggles one option's sold-out flag (e.g. 特盛 out of rice) without editing the whole group. */
export async function setOptionAvailability(
  tx: Tx,
  locationId: string,
  optionId: string,
  isAvailable: boolean,
): Promise<string> {
  const row = await tx
    .updateTable("menu_options")
    .set({ is_available: isAvailable })
    .where("id", "=", optionId)
    .where("location_id", "=", locationId)
    .returning("group_id")
    .executeTakeFirst();
  if (!row) throw Errors.notFound("option");
  return row.group_id;
}

/** Replaces the ordered list of groups attached to an item. Every group must belong to the item's branch. */
export async function setItemOptionGroups(
  tx: Tx,
  tenantId: string,
  locationId: string,
  itemId: string,
  groupIds: readonly string[],
): Promise<void> {
  if (new Set(groupIds).size !== groupIds.length)
    throw Errors.validation({ optionGroupIds: "duplicate group" });
  if (groupIds.length > MAX_OPTION_GROUPS_PER_ITEM)
    throw Errors.validation({ optionGroupIds: `at most ${String(MAX_OPTION_GROUPS_PER_ITEM)}` });
  if (groupIds.length > 0) {
    const found = await tx
      .selectFrom("menu_option_groups")
      .select("id")
      .where("location_id", "=", locationId)
      .where("id", "in", [...groupIds])
      .execute();
    if (found.length !== groupIds.length)
      throw Errors.unprocessable(
        "invalid_option_group",
        "Option group does not belong to this location",
      );
  }
  await tx.deleteFrom("menu_item_option_groups").where("menu_item_id", "=", itemId).execute();
  if (groupIds.length > 0) {
    await tx
      .insertInto("menu_item_option_groups")
      .values(
        groupIds.map((groupId, index) => ({
          tenant_id: tenantId,
          location_id: locationId,
          menu_item_id: itemId,
          group_id: groupId,
          sort_order: index,
        })),
      )
      .execute();
  }
}
