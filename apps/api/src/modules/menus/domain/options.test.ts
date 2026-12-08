import { describe, expect, it } from "vitest";
import { type OptionGroupDef, resolveOptions, validateGroupRules } from "./options.js";

const rice: OptionGroupDef = {
  id: "g-rice",
  nameJa: "ご飯の量",
  nameEn: "Rice",
  minSelect: 1,
  maxSelect: 1,
  options: [
    { id: "o-nami", nameJa: "並", nameEn: "Regular", priceDeltaYen: 0, isAvailable: true },
    { id: "o-oomori", nameJa: "大盛り", nameEn: "Large", priceDeltaYen: 100, isAvailable: true },
    {
      id: "o-tokumori",
      nameJa: "特盛",
      nameEn: "Extra large",
      priceDeltaYen: 200,
      isAvailable: false,
    },
    { id: "o-sukuname", nameJa: "少なめ", nameEn: "Small", priceDeltaYen: -50, isAvailable: true },
  ],
};
const toppings: OptionGroupDef = {
  id: "g-top",
  nameJa: "トッピング",
  nameEn: null,
  minSelect: 0,
  maxSelect: 2,
  options: [
    { id: "o-egg", nameJa: "温玉", nameEn: "Soft egg", priceDeltaYen: 80, isAvailable: true },
    { id: "o-cheese", nameJa: "チーズ", nameEn: null, priceDeltaYen: 120, isAvailable: true },
    { id: "o-negi", nameJa: "ねぎ", nameEn: null, priceDeltaYen: 50, isAvailable: true },
  ],
};

describe("resolveOptions", () => {
  it("prices base + deltas and snapshots in group/option order regardless of input order", () => {
    const r = resolveOptions(800, [rice, toppings], ["o-cheese", "o-oomori", "o-egg"]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.unitPriceYen).toBe(800 + 100 + 80 + 120);
    expect(r.deltaYen).toBe(300);
    expect(r.chosen.map((c) => c.optionId)).toEqual(["o-oomori", "o-egg", "o-cheese"]);
    expect(r.chosen[0]).toMatchObject({
      groupNameJa: "ご飯の量",
      nameJa: "大盛り",
      priceDeltaYen: 100,
    });
  });

  it("allows negative deltas", () => {
    const r = resolveOptions(800, [rice], ["o-sukuname"]);
    expect(r).toMatchObject({ ok: true, unitPriceYen: 750 });
  });

  it("rejects a missing required choice", () => {
    expect(resolveOptions(800, [rice, toppings], [])).toMatchObject({
      ok: false,
      problem: { code: "option_too_few", groupId: "g-rice", min: 1, chosen: 0 },
    });
  });

  it("rejects too many choices (single-choice group and multi-choice max)", () => {
    expect(resolveOptions(800, [rice], ["o-nami", "o-oomori"])).toMatchObject({
      ok: false,
      problem: { code: "option_too_many", groupId: "g-rice" },
    });
    expect(
      resolveOptions(800, [rice, toppings], ["o-nami", "o-egg", "o-cheese", "o-negi"]),
    ).toMatchObject({ ok: false, problem: { code: "option_too_many", groupId: "g-top", max: 2 } });
  });

  it("rejects options of other groups/items, duplicates and sold-out options", () => {
    expect(resolveOptions(800, [toppings], ["o-nami"])).toMatchObject({
      ok: false,
      problem: { code: "option_unknown", optionId: "o-nami" },
    });
    expect(resolveOptions(800, [toppings], ["o-egg", "o-egg"])).toMatchObject({
      ok: false,
      problem: { code: "option_duplicate" },
    });
    expect(resolveOptions(800, [rice], ["o-tokumori"])).toMatchObject({
      ok: false,
      problem: { code: "option_unavailable", optionId: "o-tokumori" },
    });
  });

  it("rejects a resulting negative unit price", () => {
    expect(resolveOptions(30, [rice], ["o-sukuname"])).toMatchObject({
      ok: false,
      problem: { code: "price_negative", unitPriceYen: -20 },
    });
  });

  it("an item without groups accepts no options and keeps its price", () => {
    expect(resolveOptions(500, [], [])).toEqual({
      ok: true,
      chosen: [],
      deltaYen: 0,
      unitPriceYen: 500,
    });
    expect(resolveOptions(500, [], ["o-egg"])).toMatchObject({ ok: false });
  });
});

describe("validateGroupRules", () => {
  it("accepts a valid required single-choice group", () => {
    expect(
      validateGroupRules({ minSelect: 1, maxSelect: 1, optionCount: 3, defaultCount: 1 }),
    ).toEqual({});
  });
  it("rejects max < min, no options, min > options and too many defaults", () => {
    expect(
      validateGroupRules({ minSelect: 2, maxSelect: 1, optionCount: 3, defaultCount: 0 }),
    ).toHaveProperty("maxSelect");
    expect(
      validateGroupRules({ minSelect: 0, maxSelect: 1, optionCount: 0, defaultCount: 0 }),
    ).toHaveProperty("options");
    expect(
      validateGroupRules({ minSelect: 3, maxSelect: 3, optionCount: 2, defaultCount: 0 }),
    ).toHaveProperty("minSelect");
    expect(
      validateGroupRules({ minSelect: 0, maxSelect: 1, optionCount: 3, defaultCount: 2 }),
    ).toHaveProperty("options");
  });
});
