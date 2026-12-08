"use client";
/**
 * Dish detail (bottom sheet): full-bleed photo, name, price, tags and allergens, description, the option groups
 * (radio for single choice, checkboxes for multiple, min/max/required enforced), quantity, the special request for
 * THIS line and a live total. "Add" stays disabled until every required group has a choice. Prices are previews:
 * the server re-validates and re-prices the order.
 */
import { useLocale, useTranslations } from "next-intl";
import { useId, useMemo, useState } from "react";
import { MenuItemImage } from "../../components/MenuItemImage";
import { formatYen, pickName } from "../../lib/format";
import { NOTE_MAX, QTY_MAX, noteLength } from "./cart";
import { Sheet } from "./Sheet";
import { type OptionGroup, checkSelection, defaultSelection, toggleOption } from "./options";
import { AllergenList, TagBadges } from "./tags";
import type { CustomerMenuItem } from "./types";
import { Icon, QuantityStepper, StatusPill, primaryButton } from "./ui";

export function pickDescription(
  d: { ja: string | null; en: string | null },
  locale: string,
): string | null {
  return locale === "en" ? (d.en ?? d.ja) : d.ja;
}

export function ItemSheet({
  item,
  canOrder,
  orderHint,
  priceNote,
  onAdd,
  onClose,
  initial,
}: {
  item: CustomerMenuItem;
  canOrder: boolean;
  /** Why ordering is not possible right now (shown instead of the Add button). */
  orderHint: string | null;
  /** e.g. "tax incl." when the store's prices include tax. */
  priceNote: string | null;
  onAdd: (quantity: number, note: string, optionIds: string[]) => void;
  onClose: () => void;
  /** Editing an existing cart line: start from its options/quantity/note and label the button "Update". */
  initial?: { quantity: number; note: string; optionIds: string[] } | undefined;
}) {
  const t = useTranslations("customer");
  const tc = useTranslations("common");
  const locale = useLocale();
  const [quantity, setQuantity] = useState(initial?.quantity ?? 1);
  const [note, setNote] = useState(initial?.note ?? "");
  const [selection, setSelection] = useState<string[]>(
    () => initial?.optionIds ?? defaultSelection(item),
  );
  const [tried, setTried] = useState(false);
  const check = useMemo(() => checkSelection(item, selection), [item, selection]);
  const noteId = useId();
  const counterId = useId();
  const name = pickName(item.name, locale);
  const description = pickDescription(item.description, locale);
  const orderable = canOrder && item.isAvailable;
  const length = noteLength(note);

  return (
    <Sheet
      title={name}
      closeLabel={tc("close")}
      onClose={onClose}
      // No photo: a plain titled sheet instead of a large empty placeholder.
      hideTitle
      media={
        item.image ? (
          <MenuItemImage
            image={item.image}
            name={name}
            sizes="(min-width: 640px) 520px, 100vw"
            eager
            placeholder="neutral"
            className={`aspect-[4/3] w-full ${item.isAvailable ? "" : "grayscale"}`}
            letterClassName="text-[64px]"
          />
        ) : undefined
      }
      footer={
        orderable ? (
          <div className="flex items-center gap-3">
            <QuantityStepper
              value={quantity}
              min={1}
              max={QTY_MAX}
              onChange={setQuantity}
              labels={{ dec: tc("decrease"), inc: tc("increase") }}
            />
            <button
              type="button"
              aria-disabled={!check.ok}
              onClick={() => {
                if (!check.ok) {
                  // Point at the first group that still needs a choice instead of failing silently.
                  setTried(true);
                  const first = check.missing[0];
                  if (first)
                    document
                      .getElementById(`og-${first}`)
                      ?.scrollIntoView({ behavior: "smooth", block: "center" });
                  return;
                }
                onAdd(quantity, note, selection);
              }}
              className={`${primaryButton} min-w-0 flex-1 justify-between ${check.ok ? "" : "opacity-50"}`}
            >
              <span className="truncate">
                {!check.ok && check.missing.length > 0
                  ? t("options.chooseRequired")
                  : initial
                    ? t("options.update")
                    : t("addToOrder")}
              </span>
              <span className="tabular-nums">
                {formatYen(check.unitPriceYen * quantity, locale)}
              </span>
            </button>
          </div>
        ) : (
          <p className="py-2 text-center text-[14px] font-semibold text-muted">
            {!item.isAvailable ? t("soldOut") : orderHint}
          </p>
        )
      }
    >
      <div className={`px-5 pb-6 ${item.image ? "pt-5" : "pt-1"}`}>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h3 className="text-[22px] leading-snug font-bold break-words [word-break:auto-phrase]">
              {name}
            </h3>
            {locale === "en" && item.name.en && (
              <p className="mt-0.5 text-[13px] text-muted" lang="ja">
                {item.name.ja}
              </p>
            )}
          </div>
          {!item.isAvailable && <StatusPill tone="neutral">{t("soldOut")}</StatusPill>}
        </div>
        <p className="mt-2 flex items-baseline gap-1.5">
          <span className="text-[22px] font-bold tabular-nums">
            {formatYen(item.priceYen, locale)}
          </span>
          {priceNote && <span className="text-[12px] font-medium text-muted">{priceNote}</span>}
        </p>
        <TagBadges tags={item.tags} className="mt-2" />
        {description && (
          <p className="mt-3 text-[15px] leading-[1.75] whitespace-pre-line text-ink-2">
            {description}
          </p>
        )}
        <AllergenList allergens={item.allergens} className="mt-4" />

        {item.optionGroups.length > 0 && (
          <div className="mt-6 space-y-6 border-t border-line-soft pt-5">
            {item.optionGroups.map((g) => (
              <OptionGroupField
                key={g.id}
                group={g}
                selection={selection}
                disabled={!orderable}
                showError={tried && check.missing.includes(g.id)}
                onToggle={(id) => setSelection((cur) => toggleOption(g, cur, id))}
              />
            ))}
          </div>
        )}

        {orderable && (
          <div className="mt-6 border-t border-line-soft pt-5">
            <label htmlFor={noteId} className="flex items-center gap-2">
              <Icon.Note className="size-[18px] text-muted" />
              <span className="flex-1 text-[15px] font-bold">{t("requestLabel")}</span>
              <span
                id={counterId}
                className={`text-[12px] tabular-nums ${length >= NOTE_MAX ? "font-bold text-brand-dark" : "text-muted"}`}
              >
                {length}/{NOTE_MAX}
              </span>
            </label>
            <textarea
              id={noteId}
              rows={2}
              value={note}
              aria-describedby={counterId}
              onChange={(e) => setNote(Array.from(e.target.value).slice(0, NOTE_MAX).join(""))}
              placeholder={t("requestPlaceholder")}
              className="mt-2.5 w-full resize-none rounded-[12px] border border-line bg-panel px-3.5 py-3 text-[15px] leading-relaxed transition-colors placeholder:text-placeholder focus:border-ink focus:bg-white"
            />
            <p className="mt-1.5 text-[12px] leading-relaxed text-muted">{t("requestHint")}</p>
          </div>
        )}
      </div>
    </Sheet>
  );
}

/** One option group: radio buttons (max 1) or checkboxes (max > 1), with its rule and per-option price deltas. */
function OptionGroupField({
  group,
  selection,
  disabled,
  showError,
  onToggle,
}: {
  group: OptionGroup;
  selection: readonly string[];
  disabled: boolean;
  showError: boolean;
  onToggle: (optionId: string) => void;
}) {
  const t = useTranslations("customer.options");
  const locale = useLocale();
  const single = group.maxSelect === 1;
  const chosen = group.options.filter((o) => selection.includes(o.id)).length;
  const full = !single && chosen >= group.maxSelect;
  const rule = single
    ? null
    : group.minSelect > 0
      ? group.minSelect === group.maxSelect
        ? t("chooseExactly", { count: group.maxSelect })
        : t("chooseBetween", { min: group.minSelect, max: group.maxSelect })
      : t("chooseUpTo", { count: group.maxSelect });
  return (
    <fieldset id={`og-${group.id}`} className="scroll-mt-24">
      <legend className="flex w-full items-center gap-2">
        <span className="flex-1 text-[16px] font-bold">{pickName(group.name, locale)}</span>
        <span
          className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${group.isRequired ? (showError ? "bg-brand text-white" : "bg-brand-tint text-brand-dark") : "bg-chip text-muted"}`}
        >
          {group.isRequired ? t("required") : t("optional")}
        </span>
      </legend>
      {rule && <p className="mt-0.5 text-[12px] text-muted">{rule}</p>}
      {showError && (
        <p role="alert" className="mt-1 text-[13px] font-bold text-brand-dark">
          {t("pleaseChoose")}
        </p>
      )}
      <ul className="mt-2 divide-y divide-line-soft rounded-[14px] ring-1 ring-line-soft">
        {group.options.map((o) => {
          const checked = selection.includes(o.id);
          const off = disabled || !o.isAvailable || (full && !checked);
          return (
            <li key={o.id}>
              <label
                className={`flex min-h-12 items-center gap-3 px-3.5 py-2.5 ${off ? "opacity-50" : "cursor-pointer"}`}
              >
                <input
                  type={single ? "radio" : "checkbox"}
                  name={`og-${group.id}`}
                  checked={checked}
                  disabled={off}
                  onChange={() => onToggle(o.id)}
                  onClick={() => {
                    // Radios fire no change event when re-tapped: let an optional single-choice group be cleared.
                    if (single && checked && !group.isRequired) onToggle(o.id);
                  }}
                  className="size-5 shrink-0 accent-[var(--color-brand)]"
                />
                <span className="min-w-0 flex-1 text-[15px]">{pickName(o.name, locale)}</span>
                {!o.isAvailable ? (
                  <span className="text-[12px] font-bold text-muted">{t("soldOut")}</span>
                ) : (
                  o.priceDeltaYen !== 0 && (
                    <span className="text-[14px] font-semibold tabular-nums text-ink-2">
                      {o.priceDeltaYen > 0 ? "+" : "−"}
                      {formatYen(Math.abs(o.priceDeltaYen), locale)}
                    </span>
                  )
                )}
              </label>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
