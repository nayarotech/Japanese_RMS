/**
 * Client-side mirror of the server's option rules (apps/api/src/modules/menus/domain/options.ts), used only to guide
 * the customer (disable "Add" until required choices are made, show a live price). The server re-validates and
 * re-prices every order: nothing here is trusted.
 */
import type { CustomerMenuItem } from "./types";

export type OptionGroup = CustomerMenuItem["optionGroups"][number];

/** Options pre-selected when the sheet opens: each group's available defaults (capped at its max). */
export function defaultSelection(item: CustomerMenuItem): string[] {
  return item.optionGroups.flatMap((g) =>
    g.options
      .filter((o) => o.isDefault && o.isAvailable)
      .slice(0, g.maxSelect)
      .map((o) => o.id),
  );
}

export interface SelectionCheck {
  ok: boolean;
  /** Groups that still need a choice (fewer than min selected). */
  missing: string[];
  /** Price of one portion with these options (item price + deltas). */
  unitPriceYen: number;
}

/** Validates a selection against the item's CURRENT groups (removed / sold-out options make it invalid). */
export function checkSelection(
  item: CustomerMenuItem,
  optionIds: readonly string[],
): SelectionCheck {
  const chosen = new Set(optionIds);
  const known = new Set(item.optionGroups.flatMap((g) => g.options.map((o) => o.id)));
  let ok = optionIds.every((id) => known.has(id)) && chosen.size === optionIds.length;
  let delta = 0;
  const missing: string[] = [];
  for (const g of item.optionGroups) {
    const picked = g.options.filter((o) => chosen.has(o.id));
    if (picked.length < g.minSelect) {
      missing.push(g.id);
      ok = false;
    }
    if (picked.length > g.maxSelect || picked.some((o) => !o.isAvailable)) ok = false;
    delta += picked.reduce((s, o) => s + o.priceDeltaYen, 0);
  }
  const unitPriceYen = item.priceYen + delta;
  if (unitPriceYen < 0) ok = false;
  return { ok, missing, unitPriceYen };
}

/** Toggles an option within its group: radio groups replace, checkbox groups add/remove up to `maxSelect`. */
export function toggleOption(
  group: OptionGroup,
  selection: readonly string[],
  optionId: string,
): string[] {
  const inGroup = new Set(group.options.map((o) => o.id));
  const others = selection.filter((id) => !inGroup.has(id));
  const current = selection.filter((id) => inGroup.has(id));
  if (group.maxSelect === 1) {
    // Radio: tapping the chosen option again clears it only when the group is optional.
    if (current.includes(optionId)) return group.minSelect >= 1 ? [...selection] : others;
    return [...others, optionId];
  }
  if (current.includes(optionId)) return [...others, ...current.filter((id) => id !== optionId)];
  if (current.length >= group.maxSelect) return [...selection];
  return [...others, ...current, optionId];
}

/** Selected option names in display order (cart lines, confirmations). */
export function selectedOptionNames(
  item: CustomerMenuItem,
  optionIds: readonly string[],
  pick: (n: { ja: string; en: string | null }) => string,
): string[] {
  const chosen = new Set(optionIds);
  return item.optionGroups.flatMap((g) =>
    g.options.filter((o) => chosen.has(o.id)).map((o) => pick(o.name)),
  );
}

/** Same option set regardless of order (cart line merging). */
export const sameOptions = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join() === [...b].sort().join();

/** True when the item cannot be added with one tap (it has a group that needs a choice). */
export const needsChoice = (item: CustomerMenuItem) =>
  item.optionGroups.some((g) => g.minSelect > defaultCount(g));

const defaultCount = (g: OptionGroup) =>
  Math.min(g.maxSelect, g.options.filter((o) => o.isDefault && o.isAvailable).length);
