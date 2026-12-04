/**
 * The ONE menu availability resolver. Every ordering channel (table QR, staff POS, online pickup, online delivery)
 * and every read model (customer menus, POS menu, admin preview) goes through `resolveAvailableMenus`, and every
 * order submission goes through `assertItemsOrderableAt` (via `getOrderableItems`). No controller does its own
 * date/time math.
 *
 * The service time is always decided by the SERVER: `now` for dine-in, POS and delivery (ASAP only), the validated
 * pickup slot for pickup. Clients never supply an authoritative timestamp.
 */
import type { Tx } from "../../../infrastructure/database/db.js";
import { Errors } from "../../../shared/errors/app-error.js";
import { formatMinutes, minutesOfDay } from "../../../shared/time/zoned.js";
import { getLocationSettings } from "../../restaurants/index.js";
import {
  type AvailabilityMode,
  type MenuDefinition,
  type MenuType,
  type OperatingHours,
  type OperatingWindow,
  type OrderingContext,
  type ScheduleWindow,
  isMenuAvailableAt,
  resolveAvailability,
} from "../domain/availability.js";

export interface MenuTime {
  context: OrderingContext;
  /** Authoritative, server-derived time the order is for. */
  serviceTime: Date;
  /** Online channels only: the branch's online ordering hours ("operating hours" for operating-hours menus). */
  onlineHours?: readonly OperatingWindow[] | undefined;
}

/** Dine-in has no configured operating hours: operating-hours menus follow the open dining session. */
export function operatingHoursFor(time: MenuTime): OperatingHours {
  if (time.context === "DINE_IN_QR" || time.context === "STAFF_POS") return null;
  if (!time.onlineHours) throw new Error(`onlineHours are required for ${time.context}`);
  return time.onlineHours;
}

export interface StoredMenu extends MenuDefinition {
  name: { ja: string; en: string | null };
  description: { ja: string | null; en: string | null };
  menuType: MenuType;
  displayOrder: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  windows: (ScheduleWindow & { isOvernight: boolean })[];
  /** Assigned item ids in display order. */
  itemIds: string[];
  /** Item id -> price on this menu, for items with their own price here (others use the item's normal price). */
  itemPrices: Record<string, number>;
}

/** All menus of a branch (active and inactive) with schedules and ordered assignments. Display order first. */
export async function loadMenus(tx: Tx, locationId: string): Promise<StoredMenu[]> {
  const [menus, windows, assignments] = await Promise.all([
    tx
      .selectFrom("menus")
      .selectAll()
      .where("location_id", "=", locationId)
      .orderBy("display_order")
      .orderBy("created_at")
      .orderBy("id")
      .execute(),
    tx
      .selectFrom("menu_schedules")
      .select(["menu_id", "day_of_week", "start_time", "end_time", "is_overnight", "is_active"])
      .where("location_id", "=", locationId)
      .orderBy("day_of_week")
      .orderBy("start_time")
      .execute(),
    tx
      .selectFrom("menu_item_assignments")
      .select(["menu_id", "menu_item_id", "price_yen"])
      .where("location_id", "=", locationId)
      .orderBy("display_order")
      .orderBy("menu_item_id")
      .execute(),
  ]);
  return menus.map((m) => ({
    id: m.id,
    isActive: m.is_active,
    availabilityMode: m.availability_mode satisfies AvailabilityMode,
    name: { ja: m.name_ja, en: m.name_en },
    description: { ja: m.description_ja, en: m.description_en },
    menuType: m.menu_type,
    displayOrder: m.display_order,
    version: m.version,
    createdAt: m.created_at,
    updatedAt: m.updated_at,
    windows: windows
      .filter((w) => w.menu_id === m.id)
      .map((w) => ({
        dayOfWeek: w.day_of_week,
        startTime: formatMinutes(minutesOfDay(w.start_time)),
        endTime: formatMinutes(minutesOfDay(w.end_time)),
        isActive: w.is_active,
        isOvernight: w.is_overnight,
      })),
    itemIds: assignments.filter((a) => a.menu_id === m.id).map((a) => a.menu_item_id),
    itemPrices: Object.fromEntries(
      assignments
        .filter((a) => a.menu_id === m.id && a.price_yen !== null)
        .map((a) => [a.menu_item_id, a.price_yen as number]),
    ),
  }));
}

export interface ResolvedMenu {
  id: string;
  name: { ja: string; en: string | null };
  description: { ja: string | null; en: string | null };
  menuType: MenuType;
  isAvailable: boolean;
  availableUntil: Date | null;
  nextAvailableAt: Date | null;
  /** Assigned item ids in menu order (all assignments; callers decide what to expose). */
  itemIds: string[];
  /** Item id -> price on this menu (only items with their own price here). */
  itemPrices: Record<string, number>;
}

export interface ResolvedMenus {
  context: OrderingContext;
  serviceTime: Date;
  timeZone: string;
  nextChangeAt: Date | null;
  /** ACTIVE menus only, in display order (inactive menus never appear anywhere customers or POS look). */
  menus: ResolvedMenu[];
  /** Item id -> ids of the AVAILABLE menus it is on (display order). Items absent here cannot be ordered. */
  availableItemMenus: ReadonlyMap<string, readonly string[]>;
  /** Item id -> its price on each AVAILABLE menu it is on (null = the item's normal price there). */
  availableItemPrices: ReadonlyMap<string, readonly (number | null)[]>;
}

/**
 * The price of an item at the resolved service time: its price on the menus available then (a menu without its own
 * price for the item uses the normal price). Several menus apply at once -> the lowest, so a customer is never charged
 * more because menus overlap. Not on any available menu -> the normal price (ordering is refused separately).
 */
export function priceAt(resolved: ResolvedMenus, itemId: string, normalPriceYen: number): number {
  const prices = resolved.availableItemPrices.get(itemId);
  if (!prices || prices.length === 0) return normalPriceYen;
  return Math.min(...prices.map((p) => p ?? normalPriceYen));
}

/** Which menus (and so which items) can be ordered at `time` for this channel. */
export async function resolveAvailableMenus(
  tx: Tx,
  locationId: string,
  time: MenuTime,
): Promise<ResolvedMenus> {
  const [location, stored] = await Promise.all([
    getLocationSettings(tx, locationId),
    loadMenus(tx, locationId),
  ]);
  const active = stored.filter((m) => m.isActive);
  const result = resolveAvailability(
    active,
    time.serviceTime,
    location.timeZone,
    operatingHoursFor(time),
  );
  const byId = new Map(result.menus.map((r) => [r.menuId, r]));
  const menus = active.map((m) => {
    const r = byId.get(m.id);
    return {
      id: m.id,
      name: m.name,
      description: m.description,
      menuType: m.menuType,
      isAvailable: r?.isAvailable ?? false,
      availableUntil: r?.availableUntil ?? null,
      nextAvailableAt: r?.nextAvailableAt ?? null,
      itemIds: m.itemIds,
      itemPrices: m.itemPrices,
    };
  });
  const availableItemMenus = new Map<string, string[]>();
  const availableItemPrices = new Map<string, (number | null)[]>();
  for (const m of menus) {
    if (!m.isAvailable) continue;
    for (const itemId of m.itemIds) {
      const list = availableItemMenus.get(itemId) ?? [];
      list.push(m.id);
      availableItemMenus.set(itemId, list);
      const prices = availableItemPrices.get(itemId) ?? [];
      prices.push(m.itemPrices[itemId] ?? null);
      availableItemPrices.set(itemId, prices);
    }
  }
  return {
    context: time.context,
    serviceTime: time.serviceTime,
    timeZone: location.timeZone,
    nextChangeAt: result.nextChangeAt,
    menus,
    availableItemMenus,
    availableItemPrices,
  };
}

/**
 * Server-side enforcement used by every order submission and quote: each item must be on at least one menu that is
 * available at the authoritative service time. Structured error so clients can tell the customer exactly which
 * dishes are no longer available for that time (and keep the rest of the cart).
 */
export async function assertItemsOrderableAt(
  tx: Tx,
  locationId: string,
  itemIds: readonly string[],
  time: MenuTime,
): Promise<ResolvedMenus> {
  const resolved = await resolveAvailableMenus(tx, locationId, time);
  const unique = [...new Set(itemIds)];
  const outside = unique.filter((id) => !resolved.availableItemMenus.has(id));
  if (outside.length > 0) {
    throw Errors.unprocessable(
      "item_not_available_at_time",
      "This item is no longer available for the selected ordering time",
      {
        menuItemIds: outside,
        serviceTime: time.serviceTime.toISOString(),
        context: time.context,
      },
    );
  }
  return resolved;
}

/**
 * Available menu ids at each of several instants (one database read), e.g. to label pickup slots with the menus a
 * customer could order from at that time. Hints only: the order submission is checked again.
 */
export async function availableMenuIdsAt(
  tx: Tx,
  locationId: string,
  instants: readonly Date[],
  base: Omit<MenuTime, "serviceTime">,
): Promise<string[][]> {
  if (instants.length === 0) return [];
  const [location, stored] = await Promise.all([
    getLocationSettings(tx, locationId),
    loadMenus(tx, locationId),
  ]);
  const hours = operatingHoursFor({ ...base, serviceTime: instants[0] ?? new Date() });
  const active = stored.filter((m) => m.isActive);
  return instants.map((t) =>
    active.filter((m) => isMenuAvailableAt(m, t, location.timeZone, hours)).map((m) => m.id),
  );
}
