"use client";
/**
 * 税率設定. Shows the branch's tax mode, rounding and rates. Owners may add a rate and remove an unused custom rate;
 * the provisioned standard/reduced rates, tax-inclusive pricing and rounding are read-only pending FORRES/accountant
 * approval. Percentages are converted to integer basis points by string arithmetic (no floating point).
 */
import type { RestaurantSettingsResponse } from "@restaurant-platform/contracts";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Badge, Banner, Button, ConfirmButton } from "../../components/ui";
import { staffApi } from "../../lib/api";
import { Field, INPUT, ReadOnly, Section, useSave } from "./common";

/** "8", "8.5", "10.25" -> 800, 850, 1025 basis points; null when not 0–100 with at most 2 decimals. */
export function percentToBp(text: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return bp <= 10_000 ? bp : null;
}
/** 850 -> "8.5" (exact). */
export function bpToPercent(bp: number): string {
  const whole = Math.trunc(bp / 100);
  const frac = String(bp % 100)
    .padStart(2, "0")
    .replace(/0+$/, "");
  return frac ? `${String(whole)}.${frac}` : String(whole);
}

export function TaxSection({
  s,
  reload,
}: {
  s: RestaurantSettingsResponse;
  reload: () => Promise<void>;
}) {
  const t = useTranslations("settings");
  const { busy, save, banner } = useSave(reload, () => undefined);
  const editable = s.permissions.canManage;
  const [percent, setPercent] = useState("");
  const [invalid, setInvalid] = useState(false);
  return (
    <Section id="tax" title={t("tax.title")} description={t("tax.description")}>
      {banner}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <ReadOnly
          label={t("tax.pricing")}
          value={s.tax.pricesIncludeTax ? t("tax.inclusive") : t("tax.exclusive")}
          note={t("tax.pendingApproval")}
        />
        <ReadOnly
          label={t("tax.rounding")}
          value={
            t.has(`tax.roundingModes.${s.tax.rounding}`)
              ? t(`tax.roundingModes.${s.tax.rounding}`)
              : s.tax.rounding
          }
          note={t("tax.pendingApproval")}
        />
      </div>
      <ul
        className="divide-y divide-line-soft rounded-[12px] border border-line"
        aria-label={t("tax.rates")}
      >
        {s.tax.rates.map((r) => (
          <li
            key={r.id}
            className="flex flex-wrap items-center gap-3 px-4 py-3"
            data-testid="tax-rate"
          >
            <span className="w-16 shrink-0 text-[18px] font-bold tabular-nums">
              {bpToPercent(r.rateBp)}%
            </span>
            <span className="min-w-0 flex-1">
              <Badge tone={r.kind === "custom" ? "neutral" : "light"}>
                {t(`tax.kinds.${r.kind}`)}
              </Badge>
              <span className="ml-2 text-[13px] text-muted">
                {t("tax.usedBy", { count: r.menuItems })}
              </span>
            </span>
            {editable && r.removable && (
              <ConfirmButton
                label={t("tax.remove")}
                message={t("tax.removeConfirm", { rate: bpToPercent(r.rateBp) })}
                confirmLabel={t("tax.remove")}
                cancelLabel={t("cancel")}
                className="h-9 px-3 text-[13px]"
                onConfirm={() =>
                  void save(
                    () => staffApi.send("DELETE", `/settings/tax-rates/${r.id}`),
                    t("tax.removed"),
                  )
                }
              />
            )}
          </li>
        ))}
      </ul>
      {editable && (
        <form
          aria-label={t("tax.add")}
          onSubmit={(e) => {
            e.preventDefault();
            const bp = percentToBp(percent);
            setInvalid(bp === null);
            if (bp === null) return;
            void save(
              () => staffApi.send("POST", "/settings/tax-rates", { rateBp: bp }),
              t("tax.added"),
            ).then((ok) => {
              if (ok) setPercent("");
            });
          }}
          className="flex flex-wrap items-end gap-2"
        >
          <div className="w-40">
            <Field label={t("tax.newRate")}>
              <input
                inputMode="decimal"
                value={percent}
                onChange={(e) => setPercent(e.target.value)}
                placeholder="8.5"
                aria-invalid={invalid}
                className={INPUT}
              />
            </Field>
          </div>
          <Button type="submit" className="h-11 px-4" disabled={busy || percent.trim() === ""}>
            {t("tax.add")}
          </Button>
          {invalid && (
            <p className="w-full text-[13px] text-brand-dark">{t("tax.invalidPercent")}</p>
          )}
        </form>
      )}
      <Banner tone="info">{t("tax.historyNote")}</Banner>
    </Section>
  );
}
