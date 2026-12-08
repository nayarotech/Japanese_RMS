"use client";
/**
 * POS: the table's time-limited plan (食べ放題 / 飲み放題). Start one (persons default to the party size), see the
 * time left and the ラストオーダー phase, change persons, extend, or cancel (voids the charge, reason required).
 * The charge (price per person × persons) is an ordinary bill line added by the server.
 */
import type {
  MenuPlanDto,
  MenuPlansResponse,
  SessionPlanDto,
} from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Banner, Button, Dialog, Stepper } from "../../components/ui";
import { errorKey, staffApi } from "../../lib/api";
import { formatTime, formatYen, pickName } from "../../lib/format";
import { usePlanClock } from "../customer/plan";

export function PosPlanPanel({
  sessionId,
  plan,
  serverTime,
  guestCount,
  timeZone,
  canStart,
  canEdit,
  onChanged,
}: {
  sessionId: string;
  plan: SessionPlanDto | null;
  serverTime: string;
  guestCount: number;
  timeZone: string;
  canStart: boolean;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const t = useTranslations("pos.plan");
  const tc = useTranslations();
  const locale = useLocale();
  const clock = usePlanClock(plan, serverTime);
  const [dialog, setDialog] = useState<"start" | "edit" | "cancel" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function call(method: "POST" | "PATCH" | "DELETE", body: object) {
    setError(null);
    try {
      await staffApi.send(method, `/sessions/${sessionId}/plan`, body);
      setDialog(null);
    } catch (err) {
      setError(tc(errorKey(err)));
    }
    onChanged();
  }

  if (!plan)
    return canStart ? (
      <>
        <button
          type="button"
          onClick={() => setDialog("start")}
          className="flex h-10 w-full items-center justify-center rounded-[10px] border border-dashed border-line text-[13px] font-semibold text-ink-2 hover:bg-panel"
        >
          + {t("start")}
        </button>
        {error && <Banner>{error}</Banner>}
        {dialog === "start" && (
          <StartDialog
            guestCount={guestCount}
            onClose={() => setDialog(null)}
            onStart={(planId, persons) => void call("POST", { planId, persons })}
          />
        )}
      </>
    ) : null;

  const minutes = clock ? Math.ceil(clock.leftMs / 60_000) : 0;
  const tone =
    clock?.phase === "ended"
      ? "bg-ink text-white"
      : clock?.phase === "last_order"
        ? "bg-brand text-white"
        : "bg-brand-tint text-brand-dark";
  return (
    <div className="space-y-2">
      <div className={`rounded-[12px] px-3 py-2.5 ${tone}`}>
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 truncate text-[14px] font-bold">
            {pickName(plan.name, locale)}
          </p>
          <span className="text-[12px] font-semibold tabular-nums">
            {t("persons", { count: plan.persons })} ·{" "}
            {formatYen(plan.pricePerPersonYen * plan.persons, locale)}
          </span>
        </div>
        <p className="mt-0.5 text-[12px] font-semibold opacity-90">
          {clock?.phase === "ended"
            ? t("ended")
            : clock?.phase === "last_order"
              ? t("lastOrder", { minutes })
              : t("left", {
                  minutes,
                  lo: formatTime(plan.lastOrderAt, locale, timeZone),
                  end: formatTime(plan.endsAt, locale, timeZone),
                })}
        </p>
      </div>
      {canEdit && (
        <div className="grid grid-cols-3 gap-1.5">
          <Button className="h-9 text-[12px]" onClick={() => setDialog("edit")}>
            {t("changePersons")}
          </Button>
          <Button
            className="h-9 text-[12px]"
            onClick={() => void call("PATCH", { version: plan.version, extendMinutes: 30 })}
          >
            {t("extend30")}
          </Button>
          <Button className="h-9 text-[12px]" onClick={() => setDialog("cancel")}>
            {t("cancel")}
          </Button>
        </div>
      )}
      {error && <Banner>{error}</Banner>}
      {dialog === "edit" && (
        <PersonsDialog
          initial={plan.persons}
          onClose={() => setDialog(null)}
          onSave={(persons) => void call("PATCH", { version: plan.version, persons })}
        />
      )}
      {dialog === "cancel" && (
        <CancelDialog
          onClose={() => setDialog(null)}
          onConfirm={(reason) => void call("DELETE", { version: plan.version, reason })}
        />
      )}
    </div>
  );
}

function StartDialog({
  guestCount,
  onClose,
  onStart,
}: {
  guestCount: number;
  onClose: () => void;
  onStart: (planId: string, persons: number) => void;
}) {
  const t = useTranslations("pos.plan");
  const tc = useTranslations();
  const locale = useLocale();
  const [plans, setPlans] = useState<MenuPlanDto[] | null>(null);
  const [planId, setPlanId] = useState("");
  const [persons, setPersons] = useState(Math.max(1, guestCount));
  useEffect(() => {
    staffApi
      .get<MenuPlansResponse>("/menu/plans?active=1")
      .then((r) => {
        setPlans(r.plans);
        setPlanId(r.plans[0]?.id ?? "");
      })
      .catch(() => setPlans([]));
  }, []);
  const chosen = plans?.find((p) => p.id === planId);
  return (
    <Dialog title={t("start")} onClose={onClose}>
      {plans === null ? (
        <p className="text-[14px] text-muted">{tc("common.loading")}</p>
      ) : plans.length === 0 ? (
        <p className="text-[14px] text-muted">{t("noPlans")}</p>
      ) : (
        <div className="space-y-3">
          <ul className="space-y-1.5">
            {plans.map((p) => (
              <li key={p.id}>
                <label
                  className={`flex cursor-pointer items-center gap-3 rounded-[10px] border px-3 py-2.5 ${planId === p.id ? "border-ink bg-panel" : "border-line"}`}
                >
                  <input
                    type="radio"
                    name="plan"
                    checked={planId === p.id}
                    onChange={() => setPlanId(p.id)}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14px] font-bold">{pickName(p.name, locale)}</span>
                    <span className="block text-[12px] text-muted">
                      {t("planLine", {
                        price: formatYen(p.pricePerPersonYen, locale),
                        minutes: p.durationMinutes,
                        lo: p.lastOrderMinutes,
                      })}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <div className="flex items-center justify-between">
            <span className="text-[14px] font-medium">{t("personsLabel")}</span>
            <Stepper
              value={persons}
              min={1}
              max={99}
              onChange={setPersons}
              labels={{ dec: tc("common.decrease"), inc: tc("common.increase") }}
            />
          </div>
          {chosen && (
            <p className="text-right text-[15px] font-bold">
              {t("charge", { amount: formatYen(chosen.pricePerPersonYen * persons, locale) })}
            </p>
          )}
        </div>
      )}
      <div className="mt-5 grid grid-cols-2 gap-2">
        <Button className="h-12" onClick={onClose}>
          {tc("common.cancel")}
        </Button>
        <Button
          variant="dark"
          className="h-12"
          disabled={!planId}
          onClick={() => onStart(planId, persons)}
        >
          {t("startConfirm")}
        </Button>
      </div>
    </Dialog>
  );
}

function PersonsDialog({
  initial,
  onClose,
  onSave,
}: {
  initial: number;
  onClose: () => void;
  onSave: (persons: number) => void;
}) {
  const t = useTranslations("pos.plan");
  const tc = useTranslations();
  const [persons, setPersons] = useState(initial);
  return (
    <Dialog title={t("changePersons")} onClose={onClose}>
      <div className="flex items-center justify-between">
        <span className="text-[14px] font-medium">{t("personsLabel")}</span>
        <Stepper
          value={persons}
          min={1}
          max={99}
          onChange={setPersons}
          labels={{ dec: tc("common.decrease"), inc: tc("common.increase") }}
        />
      </div>
      <div className="mt-5 grid grid-cols-2 gap-2">
        <Button className="h-12" onClick={onClose}>
          {tc("common.cancel")}
        </Button>
        <Button
          variant="dark"
          className="h-12"
          disabled={persons === initial}
          onClick={() => onSave(persons)}
        >
          {tc("common.save")}
        </Button>
      </div>
    </Dialog>
  );
}

function CancelDialog({
  onClose,
  onConfirm,
}: {
  onClose: () => void;
  onConfirm: (reason: string) => void;
}) {
  const t = useTranslations("pos.plan");
  const tc = useTranslations();
  const [reason, setReason] = useState("");
  return (
    <Dialog title={t("cancel")} onClose={onClose}>
      <p className="text-[14px] text-ink-2">{t("cancelConfirm")}</p>
      <label className="mt-3 block text-[13px] font-medium">
        {t("cancelReason")}
        <input
          value={reason}
          maxLength={200}
          autoFocus
          onChange={(e) => setReason(e.target.value)}
          className="mt-1 h-11 w-full rounded-[10px] border border-line px-3"
        />
      </label>
      <div className="mt-5 grid grid-cols-2 gap-2">
        <Button className="h-12" onClick={onClose}>
          {tc("common.cancel")}
        </Button>
        <Button
          variant="brand"
          className="h-12"
          disabled={!reason.trim()}
          onClick={() => onConfirm(reason.trim())}
        >
          {t("cancel")}
        </Button>
      </div>
    </Dialog>
  );
}
