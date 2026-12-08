"use client";
/**
 * Staff option picker (POS): the same rules as the customer item sheet (shared helpers in features/customer/options),
 * in a compact dialog for fast order entry. Prices are previews; the server re-validates and re-prices.
 */
import type { MenuItemDto } from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { Button, Dialog } from "../../components/ui";
import { formatYen, pickName } from "../../lib/format";
import { checkSelection, defaultSelection, toggleOption } from "../customer/options";

export function OptionPickerDialog({
  item,
  initial,
  onConfirm,
  onClose,
}: {
  item: MenuItemDto;
  initial?: string[] | undefined;
  onConfirm: (optionIds: string[]) => void;
  onClose: () => void;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const [selection, setSelection] = useState<string[]>(() => initial ?? defaultSelection(item));
  const check = useMemo(() => checkSelection(item, selection), [item, selection]);

  return (
    <Dialog title={pickName(item.name, locale)} onClose={onClose} wide>
      <div className="space-y-5">
        {item.optionGroups.map((g) => {
          const single = g.maxSelect === 1;
          const chosen = g.options.filter((o) => selection.includes(o.id)).length;
          const missing = check.missing.includes(g.id);
          return (
            <fieldset key={g.id}>
              <legend className="flex w-full items-center gap-2 text-[14px] font-bold">
                <span className="flex-1">{pickName(g.name, locale)}</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] ${g.isRequired ? (missing ? "bg-brand text-white" : "bg-brand-tint text-brand-dark") : "bg-chip text-muted"}`}
                >
                  {g.isRequired ? t("customer.options.required") : t("customer.options.optional")}
                  {!single && ` · ${String(chosen)}/${String(g.maxSelect)}`}
                </span>
              </legend>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {g.options.map((o) => {
                  const on = selection.includes(o.id);
                  const off = !o.isAvailable || (!single && !on && chosen >= g.maxSelect);
                  return (
                    <button
                      key={o.id}
                      type="button"
                      role={single ? "radio" : "checkbox"}
                      aria-checked={on}
                      disabled={off}
                      onClick={() => setSelection((cur) => toggleOption(g, cur, o.id))}
                      className={`min-h-12 rounded-[10px] border px-3 py-2 text-left text-[13px] font-semibold transition-colors disabled:opacity-40 ${on ? "border-ink bg-ink text-white" : "border-line bg-white text-ink-2"}`}
                    >
                      <span className="block">{pickName(o.name, locale)}</span>
                      <span className={`block text-[12px] ${on ? "text-white/80" : "text-muted"}`}>
                        {!o.isAvailable
                          ? t("customer.options.soldOut")
                          : o.priceDeltaYen === 0
                            ? "±0"
                            : `${o.priceDeltaYen > 0 ? "+" : "−"}${formatYen(Math.abs(o.priceDeltaYen), locale)}`}
                      </span>
                    </button>
                  );
                })}
              </div>
            </fieldset>
          );
        })}
      </div>
      <div className="mt-5 flex items-center gap-3 border-t border-line-soft pt-4">
        <span className="flex-1 text-[18px] font-bold tabular-nums">
          {formatYen(check.unitPriceYen, locale)}
        </span>
        <Button className="h-11 px-4" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button
          variant="dark"
          className="h-11 px-5"
          disabled={!check.ok}
          onClick={() => onConfirm(selection)}
        >
          {t("pos.addWithOptions")}
        </Button>
      </div>
    </Dialog>
  );
}
