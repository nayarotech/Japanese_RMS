"use client";
/** Item tags (おすすめ / 人気 / 新商品 / 辛い) and allergen chips, shared by menu cards and the item sheet. */
import type { Allergen, MenuItemTag } from "@restaurant-platform/contracts";
import { useTranslations } from "next-intl";

const TAG_STYLE: Record<MenuItemTag, string> = {
  recommended: "bg-brand text-white",
  popular: "bg-ink text-white",
  new: "bg-ok/10 text-ok",
  spicy: "bg-brand-tint text-brand-dark",
};

export function TagBadges({
  tags,
  className = "",
}: {
  tags: readonly MenuItemTag[];
  className?: string;
}) {
  const t = useTranslations("menuTags");
  if (tags.length === 0) return null;
  return (
    <span className={`flex flex-wrap gap-1 ${className}`}>
      {tags.map((tag) => (
        <span
          key={tag}
          className={`rounded-full px-2 py-0.5 text-[11px] leading-4 font-bold ${TAG_STYLE[tag]}`}
        >
          {t(tag)}
        </span>
      ))}
    </span>
  );
}

/** Pictograms for the card view (the full, named list is in the item detail). */
const ALLERGEN_ICON: Record<Allergen, string> = {
  shrimp: "🦐",
  crab: "🦀",
  walnut: "🌰",
  wheat: "🌾",
  buckwheat: "🍜",
  egg: "🥚",
  milk: "🥛",
  peanut: "🥜",
  almond: "🌰",
  abalone: "🐚",
  squid: "🦑",
  salmon_roe: "🔴",
  orange: "🍊",
  cashew: "🌰",
  kiwi: "🥝",
  beef: "🐄",
  sesame: "⚪",
  salmon: "🐟",
  mackerel: "🐟",
  soybean: "🫘",
  chicken: "🐔",
  banana: "🍌",
  pork: "🐖",
  matsutake: "🍄",
  peach: "🍑",
  yam: "🍠",
  apple: "🍎",
  gelatin: "🍮",
};
const CARD_MAX = 5;

/** Compact allergen pictograms on menu cards; each has its name as a tooltip and for screen readers. */
export function AllergenIcons({
  allergens,
  className = "",
}: {
  allergens: readonly Allergen[];
  className?: string;
}) {
  const t = useTranslations("allergens");
  if (allergens.length === 0) return null;
  const shown = allergens.slice(0, CARD_MAX);
  const names = allergens.map((a) => t(a)).join("、");
  return (
    <span
      role="img"
      aria-label={`${t("title")}: ${names}`}
      title={names}
      className={`flex flex-wrap items-center gap-1 ${className}`}
    >
      {shown.map((a) => (
        <span
          key={a}
          aria-hidden
          className="flex h-6 items-center gap-0.5 rounded-full bg-panel px-1.5 text-[11px] font-semibold text-ink-2 ring-1 ring-line-soft"
        >
          <span className="text-[12px] leading-none">{ALLERGEN_ICON[a]}</span>
          {t(a)}
        </span>
      ))}
      {allergens.length > CARD_MAX && (
        <span aria-hidden className="text-[11px] font-semibold text-muted">
          +{allergens.length - CARD_MAX}
        </span>
      )}
    </span>
  );
}

/** Allergen chips with a heading. Shown in the item detail; cards show only a compact count. */
export function AllergenList({
  allergens,
  className = "",
}: {
  allergens: readonly Allergen[];
  className?: string;
}) {
  const t = useTranslations("allergens");
  if (allergens.length === 0) return null;
  return (
    <div className={className}>
      <p className="text-[12px] font-bold text-muted">{t("title")}</p>
      <ul className="mt-1.5 flex flex-wrap gap-1.5" aria-label={t("title")}>
        {allergens.map((a) => (
          <li
            key={a}
            className="rounded-[8px] bg-panel px-2 py-1 text-[12px] font-semibold text-ink-2 ring-1 ring-line-soft"
          >
            {t(a)}
          </li>
        ))}
      </ul>
      <p className="mt-1.5 text-[11px] leading-relaxed text-muted">{t("note")}</p>
    </div>
  );
}
