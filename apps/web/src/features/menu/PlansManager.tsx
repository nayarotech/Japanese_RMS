"use client";
/**
 * Time-limited plans (食べ放題 / 飲み放題 / コース): price per person (tax-inclusive integer yen), time limit, when the
 * ラストオーダー warning starts, and the menu items included at ¥0. Staff start a plan on a table from the POS.
 * A plan that has been used cannot be deleted (history), only turned off.
 */
import type {
  MenuPlanDto,
  MenuPlanInputDto,
  StaffMenuResponse,
} from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { Banner, Button, Dialog } from "../../components/ui";
import { errorKey, staffApi } from "../../lib/api";
import { formatYen, pickName, ratePercent } from "../../lib/format";

export function PlansDialog({
  plans,
  menu,
  onClose,
  onChanged,
}: {
  plans: MenuPlanDto[];
  menu: StaffMenuResponse;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const t = useTranslations("adminMenu.plans");
  const tc = useTranslations();
  const locale = useLocale();
  const [editing, setEditing] = useState<MenuPlanDto | "new" | null>(null);

  if (editing)
    return (
      <PlanEditor
        plan={editing === "new" ? null : editing}
        menu={menu}
        onClose={() => setEditing(null)}
        onSaved={async () => {
          await onChanged();
          setEditing(null);
        }}
      />
    );

  return (
    <Dialog title={t("title")} onClose={onClose} wide>
      <p className="text-[13px] text-muted">{t("intro")}</p>
      <ul className="mt-4 space-y-3">
        {plans.length === 0 && (
          <li className="rounded-[12px] border border-dashed border-line px-4 py-6 text-center text-[13px] text-muted">
            {t("empty")}
          </li>
        )}
        {plans.map((p) => (
          <li key={p.id} className="flex items-center gap-3 rounded-[12px] border border-line p-3">
            <div className="min-w-0 flex-1">
              <p className={`text-[15px] font-bold ${p.isActive ? "" : "text-muted"}`}>
                {pickName(p.name, locale)}
                {!p.isActive && (
                  <span className="ml-2 text-[12px] font-semibold">({t("inactive")})</span>
                )}
              </p>
              <p className="text-[12px] text-muted">
                {t("summary", {
                  price: formatYen(p.pricePerPersonYen, locale),
                  minutes: p.durationMinutes,
                  lo: p.lastOrderMinutes,
                  count: p.itemIds.length,
                })}
              </p>
            </div>
            <Button className="h-9 px-3 text-[13px]" onClick={() => setEditing(p)}>
              {tc("adminMenu.edit")}
            </Button>
          </li>
        ))}
      </ul>
      <div className="mt-5 grid grid-cols-2 gap-2">
        <Button className="h-12" onClick={onClose}>
          {tc("common.close")}
        </Button>
        <Button variant="dark" className="h-12" onClick={() => setEditing("new")}>
          + {t("add")}
        </Button>
      </div>
    </Dialog>
  );
}

function PlanEditor({
  plan,
  menu,
  onClose,
  onSaved,
}: {
  plan: MenuPlanDto | null;
  menu: StaffMenuResponse;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const t = useTranslations("adminMenu.plans");
  const tc = useTranslations();
  const locale = useLocale();
  const [nameJa, setNameJa] = useState(plan?.name.ja ?? "");
  const [nameEn, setNameEn] = useState(plan?.name.en ?? "");
  const [price, setPrice] = useState(plan ? String(plan.pricePerPersonYen) : "");
  const [duration, setDuration] = useState(String(plan?.durationMinutes ?? 90));
  const [lastOrder, setLastOrder] = useState(String(plan?.lastOrderMinutes ?? 30));
  const [taxRateId, setTaxRateId] = useState(plan?.taxRateId ?? menu.taxRates[0]?.id ?? "");
  const [isActive, setIsActive] = useState(plan?.isActive ?? true);
  const [itemIds, setItemIds] = useState<Set<string>>(new Set(plan?.itemIds ?? []));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const priceYen = Number(price);
  const durationMin = Number(duration);
  const loMin = Number(lastOrder);
  const problem = useMemo(() => {
    if (!nameJa.trim()) return t("errName");
    if (!/^\d+$/.test(price.trim()) || priceYen > 10_000_000) return t("errPrice");
    if (!Number.isInteger(durationMin) || durationMin < 10 || durationMin > 1440)
      return t("errDuration");
    if (!Number.isInteger(loMin) || loMin < 0 || loMin >= durationMin) return t("errLastOrder");
    if (!taxRateId) return t("errTax");
    return null;
  }, [nameJa, price, priceYen, durationMin, loMin, taxRateId, t]);

  const toggle = (ids: string[], on: boolean) =>
    setItemIds((cur) => {
      const next = new Set(cur);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  async function save() {
    if (problem) return;
    const body: MenuPlanInputDto = {
      nameJa: nameJa.trim(),
      nameEn: nameEn.trim() || null,
      pricePerPersonYen: priceYen,
      taxRateId,
      durationMinutes: durationMin,
      lastOrderMinutes: loMin,
      isActive,
      itemIds: [...itemIds],
    };
    setSaving(true);
    setError(null);
    try {
      if (plan)
        await staffApi.send("PUT", `/menu/plans/${plan.id}`, { ...body, version: plan.version });
      else await staffApi.send("POST", "/menu/plans", body);
      await onSaved();
    } catch (err) {
      setError(tc(errorKey(err)));
      setSaving(false);
    }
  }

  async function remove() {
    if (!plan) return;
    setSaving(true);
    setError(null);
    try {
      await staffApi.send("DELETE", `/menu/plans/${plan.id}`, { version: plan.version });
      await onSaved();
    } catch (err) {
      setError(tc(errorKey(err)));
      setSaving(false);
    }
  }

  const input = "mt-1 h-10 w-full rounded-[8px] border border-line px-2.5 text-[14px]";
  return (
    <Dialog
      title={plan ? t("edit") : t("add")}
      onClose={() => {
        if (!saving) onClose();
      }}
      wide
    >
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2">
          <label className="text-[13px] font-medium">
            {t("nameJa")}
            <input
              value={nameJa}
              maxLength={60}
              autoFocus
              placeholder="食べ放題 90分"
              onChange={(e) => setNameJa(e.target.value)}
              className={input}
            />
          </label>
          <label className="text-[13px] font-medium">
            {t("nameEn")}
            <input
              value={nameEn}
              maxLength={60}
              placeholder="All-you-can-eat 90 min"
              onChange={(e) => setNameEn(e.target.value)}
              className={input}
            />
          </label>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <label className="text-[13px] font-medium">
            {t("pricePerPerson")}
            <input
              inputMode="numeric"
              value={price}
              placeholder="3980"
              onChange={(e) => setPrice(e.target.value)}
              className={input}
            />
          </label>
          <label className="text-[13px] font-medium">
            {t("duration")}
            <input
              type="number"
              min={10}
              max={1440}
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
              className={input}
            />
          </label>
          <label className="text-[13px] font-medium">
            {t("lastOrder")}
            <input
              type="number"
              min={0}
              max={720}
              value={lastOrder}
              onChange={(e) => setLastOrder(e.target.value)}
              className={input}
            />
          </label>
          <label className="text-[13px] font-medium">
            {t("taxRate")}
            <select
              value={taxRateId}
              onChange={(e) => setTaxRateId(e.target.value)}
              className={input}
            >
              {menu.taxRates.map((r) => (
                <option key={r.id} value={r.id}>
                  {ratePercent(r.rateBp)}%
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="text-[12px] text-muted">{t("taxNote")}</p>
        <label className="flex items-center gap-2 text-[14px]">
          <input
            type="checkbox"
            checked={isActive}
            onChange={(e) => setIsActive(e.target.checked)}
          />
          {t("activeLabel")}
        </label>

        <div>
          <p className="text-[13px] font-bold">
            {t("items")}{" "}
            <span className="font-medium text-muted">
              {t("itemsSelected", { count: itemIds.size })}
            </span>
          </p>
          <div className="mt-2 max-h-[40dvh] space-y-3 overflow-y-auto rounded-[10px] border border-line p-3">
            {menu.categories.map((c) => {
              const ids = c.items.map((i) => i.id);
              const all = ids.length > 0 && ids.every((id) => itemIds.has(id));
              return (
                <fieldset key={c.id}>
                  <legend className="flex w-full items-center gap-2 text-[13px] font-bold">
                    {pickName(c.name, locale)}
                    {ids.length > 0 && (
                      <button
                        type="button"
                        onClick={() => toggle(ids, !all)}
                        className="ml-auto text-[12px] font-semibold text-brand"
                      >
                        {all ? t("none") : t("all")}
                      </button>
                    )}
                  </legend>
                  <div className="mt-1 grid grid-cols-1 gap-x-3 sm:grid-cols-2">
                    {c.items.map((i) => (
                      <label key={i.id} className="flex min-h-9 items-center gap-2 text-[14px]">
                        <input
                          type="checkbox"
                          checked={itemIds.has(i.id)}
                          onChange={(e) => toggle([i.id], e.target.checked)}
                        />
                        <span className="min-w-0 flex-1 truncate">{pickName(i.name, locale)}</span>
                        <span className="text-[12px] text-muted tabular-nums">
                          {formatYen(i.priceYen, locale)}
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              );
            })}
          </div>
        </div>

        {(error ?? problem) && <Banner tone={error ? "error" : "info"}>{error ?? problem}</Banner>}
        <div className="flex gap-2">
          {plan && (
            <Button className="h-12 px-4" disabled={saving} onClick={() => void remove()}>
              {t("delete")}
            </Button>
          )}
          <Button className="h-12 flex-1" disabled={saving} onClick={onClose}>
            {tc("common.cancel")}
          </Button>
          <Button
            variant="dark"
            className="h-12 flex-1"
            disabled={saving || problem !== null}
            onClick={() => void save()}
          >
            {tc("common.save")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
