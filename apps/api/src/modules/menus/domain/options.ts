/**
 * Option selection rules (pure, no I/O). The ONE place that decides whether a set of chosen options is valid for an
 * item and what it costs; used by order submission for every channel (POS, table QR, online).
 *
 * Rules:
 * - Only options of groups attached to the item (and active) may be chosen; each at most once.
 * - Per group: min_select <= chosen <= max_select. A group with min_select >= 1 is required.
 * - A sold-out option cannot be chosen.
 * - Unit price = item price + sum of option deltas (integer yen) and must not be negative.
 */

export interface OptionDef {
  id: string;
  nameJa: string;
  nameEn: string | null;
  priceDeltaYen: number;
  isAvailable: boolean;
}

export interface OptionGroupDef {
  id: string;
  nameJa: string;
  nameEn: string | null;
  minSelect: number;
  maxSelect: number;
  options: OptionDef[];
}

export interface ChosenOption {
  groupId: string;
  groupNameJa: string;
  groupNameEn: string | null;
  optionId: string;
  nameJa: string;
  nameEn: string | null;
  priceDeltaYen: number;
}

export type OptionProblem =
  | { code: "option_unknown"; optionId: string }
  | { code: "option_duplicate"; optionId: string }
  | { code: "option_unavailable"; optionId: string }
  | { code: "option_too_few"; groupId: string; min: number; chosen: number }
  | { code: "option_too_many"; groupId: string; max: number; chosen: number }
  | { code: "price_negative"; unitPriceYen: number };

export type OptionResolution =
  | { ok: true; chosen: ChosenOption[]; deltaYen: number; unitPriceYen: number }
  | { ok: false; problem: OptionProblem };

/**
 * Validates `optionIds` against the item's attached groups (in display order) and prices the line.
 * Chosen options are returned in group order, then option order: the snapshot is stable whatever order the client sent.
 */
export function resolveOptions(
  basePriceYen: number,
  groups: readonly OptionGroupDef[],
  optionIds: readonly string[],
): OptionResolution {
  const seen = new Set<string>();
  for (const id of optionIds) {
    if (seen.has(id)) return { ok: false, problem: { code: "option_duplicate", optionId: id } };
    seen.add(id);
  }
  const owner = new Map<string, OptionGroupDef>();
  for (const g of groups) for (const o of g.options) owner.set(o.id, g);
  for (const id of optionIds) {
    if (!owner.has(id)) return { ok: false, problem: { code: "option_unknown", optionId: id } };
  }

  const chosen: ChosenOption[] = [];
  let delta = 0;
  for (const g of groups) {
    const picked = g.options.filter((o) => seen.has(o.id));
    if (picked.length < g.minSelect)
      return {
        ok: false,
        problem: { code: "option_too_few", groupId: g.id, min: g.minSelect, chosen: picked.length },
      };
    if (picked.length > g.maxSelect)
      return {
        ok: false,
        problem: {
          code: "option_too_many",
          groupId: g.id,
          max: g.maxSelect,
          chosen: picked.length,
        },
      };
    for (const o of picked) {
      if (!o.isAvailable)
        return { ok: false, problem: { code: "option_unavailable", optionId: o.id } };
      delta += o.priceDeltaYen;
      chosen.push({
        groupId: g.id,
        groupNameJa: g.nameJa,
        groupNameEn: g.nameEn,
        optionId: o.id,
        nameJa: o.nameJa,
        nameEn: o.nameEn,
        priceDeltaYen: o.priceDeltaYen,
      });
    }
  }
  const unitPriceYen = basePriceYen + delta;
  if (unitPriceYen < 0) return { ok: false, problem: { code: "price_negative", unitPriceYen } };
  return { ok: true, chosen, deltaYen: delta, unitPriceYen };
}

/** Admin-side rule check for a group definition. Returns field errors (empty = valid). */
export function validateGroupRules(input: {
  minSelect: number;
  maxSelect: number;
  optionCount: number;
  defaultCount: number;
}): Record<string, string> {
  const errors: Record<string, string> = {};
  if (input.maxSelect < input.minSelect) errors["maxSelect"] = "must be >= minSelect";
  if (input.optionCount === 0) errors["options"] = "at least one option is required";
  else if (input.minSelect > input.optionCount)
    errors["minSelect"] = "cannot exceed the number of options";
  if (input.defaultCount > input.maxSelect) errors["options"] = "more defaults than maxSelect";
  return errors;
}
