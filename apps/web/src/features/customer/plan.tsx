"use client";
/**
 * Time-limited plan (食べ放題 / 飲み放題) on the guest tablet: a banner with the time left, the ラストオーダー warning and
 * the time-over notice. The phase is recomputed on the device every second from the server's times (corrected for
 * clock skew with `serverTime`), so it flips without a refetch; the server still refuses orders after the end.
 */
import type { PlanPhase, PublicPlanDto } from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { pickName } from "../../lib/format";
import { Icon } from "./ui";

export interface PlanClock {
  phase: PlanPhase;
  /** Milliseconds until the end (0 once over). */
  leftMs: number;
  /** Milliseconds until last order (0 once reached). */
  toLastOrderMs: number;
}

/** Ticks once a second while a plan is shown; null without a plan. */
export function usePlanClock(plan: PublicPlanDto | null, serverTime: string | undefined) {
  // Server minus device clock, measured when the response arrived.
  const skew = useMemo(() => (serverTime ? Date.parse(serverTime) - Date.now() : 0), [serverTime]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!plan) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [plan]);
  if (!plan) return null;
  const t = now + skew;
  const ends = Date.parse(plan.endsAt);
  const lo = Date.parse(plan.lastOrderAt);
  const phase: PlanPhase = t >= ends ? "ended" : t >= lo ? "last_order" : "running";
  return {
    phase,
    leftMs: Math.max(0, ends - t),
    toLastOrderMs: Math.max(0, lo - t),
  } satisfies PlanClock;
}

const mmss = (ms: number) => {
  const s = Math.ceil(ms / 1000);
  const m = Math.floor(s / 60);
  return `${String(m)}:${String(s % 60).padStart(2, "0")}`;
};

export function PlanBanner({ plan, clock }: { plan: PublicPlanDto; clock: PlanClock }) {
  const t = useTranslations("customer.plan");
  const locale = useLocale();
  const name = pickName(plan.name, locale);
  const minutes = Math.ceil(clock.leftMs / 60_000);
  const timeFmt = new Intl.DateTimeFormat(locale === "en" ? "en-US" : "ja-JP", {
    hour: "2-digit",
    minute: "2-digit",
  });
  const tone =
    clock.phase === "ended"
      ? "bg-ink text-white"
      : clock.phase === "last_order"
        ? "bg-brand text-white"
        : "bg-brand-tint text-brand-dark";
  return (
    <div
      role={clock.phase === "running" ? "status" : "alert"}
      aria-live="polite"
      className={`flex items-center gap-3 rounded-[16px] px-4 py-3 ${tone}`}
    >
      <Icon.Clock className="size-6 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-semibold opacity-90">{name}</p>
        <p className="text-[15px] leading-snug font-bold">
          {clock.phase === "ended"
            ? t("ended")
            : clock.phase === "last_order"
              ? t("lastOrderNow")
              : t("lastOrderAt", { time: timeFmt.format(new Date(plan.lastOrderAt)) })}
        </p>
      </div>
      {clock.phase !== "ended" && (
        <div className="shrink-0 text-right">
          <p className="text-[11px] font-semibold opacity-80">{t("left")}</p>
          <p className="text-[20px] leading-none font-bold tabular-nums">
            {minutes <= 10 ? mmss(clock.leftMs) : t("minutes", { count: minutes })}
          </p>
        </div>
      )}
    </div>
  );
}

/** 呼び出し: header button that calls staff to the table; shows "calling" until staff acknowledge. */
export function CallStaffButton({
  called,
  busy,
  onCall,
}: {
  called: boolean;
  busy: boolean;
  onCall: () => void;
}) {
  const t = useTranslations("customer.callStaff");
  return (
    <button
      type="button"
      onClick={onCall}
      disabled={busy || called}
      aria-live="polite"
      className={`flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-bold transition-[background-color,transform] active:scale-95 disabled:cursor-default ${called ? "bg-brand text-white" : "bg-chip text-ink hover:bg-line"}`}
    >
      <Icon.Bell className={`size-5 ${called ? "motion-safe:animate-pulse" : ""}`} />
      <span className="max-[359px]:sr-only">{called ? t("calling") : t("button")}</span>
    </button>
  );
}
