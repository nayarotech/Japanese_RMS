"use client";
/**
 * Admin live preview: the real table-QR screen (/t/preview) in a phone frame (390×844, scaled to fit). It shows
 * exactly what guests get from the server (same filters, time-of-day prices, plan rules) and never places orders.
 * Controls: language, a simulated time (lunch vs dinner), hidden items, and a plan running. The parent calls
 * `refresh()` (via the returned ref) after every save; the frame reloads its data without losing scroll position.
 */
import type { MenuPlanDto } from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { pickName } from "../../lib/format";
import { PREVIEW_REFRESH } from "../customer/preview";

export interface CustomerPreviewHandle {
  refresh: () => void;
}

const W = 390;
const H = 844;
/** Phone status bar (the notch lives here, never over the page). */
const BAR = 26;
/** Fit the whole phone in the window: leaves room for the page header and the controls. */
const fitScale = () =>
  typeof window === "undefined"
    ? 0.7
    : Math.min(0.85, Math.max(0.5, (window.innerHeight - 330) / (H + BAR)));

const todayLocal = () => {
  const d = new Date();
  return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function CustomerPreview({
  plans,
  ref,
}: {
  plans: MenuPlanDto[];
  ref?: Ref<CustomerPreviewHandle>;
}) {
  const t = useTranslations("adminMenu.preview");
  const locale = useLocale();
  const frame = useRef<HTMLIFrameElement>(null);
  const [lang, setLang] = useState<"ja" | "en">(locale === "en" ? "en" : "ja");
  const [timeMode, setTimeMode] = useState<"now" | "at">("now");
  const [date, setDate] = useState(todayLocal);
  const [time, setTime] = useState("12:00");
  const [hidden, setHidden] = useState(false);
  const [planId, setPlanId] = useState("");
  const [scale, setScale] = useState(0.7);
  useEffect(() => {
    const onResize = () => setScale(fitScale());
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useImperativeHandle(ref, () => ({
    refresh: () =>
      frame.current?.contentWindow?.postMessage({ type: PREVIEW_REFRESH }, window.location.origin),
  }));

  const q = new URLSearchParams({ lang });
  if (timeMode === "at" && date && time) {
    q.set("date", date);
    q.set("time", time);
  }
  if (hidden) q.set("hidden", "1");
  if (planId) q.set("planId", planId);

  const chip = (on: boolean) =>
    `h-8 rounded-full px-3 text-[12px] font-semibold ${on ? "bg-ink text-white" : "bg-chip text-ink-2"}`;
  return (
    <aside aria-label={t("title")} className="flex flex-col items-center gap-3">
      <div className="w-full space-y-2 rounded-[12px] border border-line bg-white p-3 text-[12px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 font-bold">{t("language")}</span>
          {(["ja", "en"] as const).map((l) => (
            <button
              key={l}
              type="button"
              className={chip(lang === l)}
              aria-pressed={lang === l}
              onClick={() => setLang(l)}
            >
              {l === "ja" ? "日本語" : "EN"}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 font-bold">{t("time")}</span>
          <button
            type="button"
            className={chip(timeMode === "now")}
            aria-pressed={timeMode === "now"}
            onClick={() => setTimeMode("now")}
          >
            {t("now")}
          </button>
          <button
            type="button"
            className={chip(timeMode === "at" && time === "12:00")}
            onClick={() => {
              setTimeMode("at");
              setTime("12:00");
            }}
          >
            {t("lunch")}
          </button>
          <button
            type="button"
            className={chip(timeMode === "at" && time === "19:00")}
            onClick={() => {
              setTimeMode("at");
              setTime("19:00");
            }}
          >
            {t("dinner")}
          </button>
          {timeMode === "at" && (
            <span className="flex items-center gap-1">
              <input
                type="date"
                value={date}
                aria-label={t("date")}
                onChange={(e) => setDate(e.target.value)}
                className="h-8 rounded-[8px] border border-line px-1.5"
              />
              <input
                type="time"
                value={time}
                aria-label={t("time")}
                onChange={(e) => setTime(e.target.value)}
                className="h-8 rounded-[8px] border border-line px-1.5"
              />
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} />
            {t("showHidden")}
          </label>
          {plans.length > 0 && (
            <label className="flex items-center gap-1.5">
              {t("plan")}
              <select
                value={planId}
                onChange={(e) => setPlanId(e.target.value)}
                className="h-8 rounded-[8px] border border-line px-1.5"
              >
                <option value="">{t("noPlan")}</option>
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {pickName(p.name, locale)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </div>
      <div
        className="shrink-0 overflow-hidden rounded-[40px] bg-ink p-[9px] shadow-xl shadow-ink/25"
        style={{ width: W * scale + 18, height: (H + BAR) * scale + 18 }}
      >
        <div className="flex flex-col overflow-hidden rounded-[32px] bg-white">
          <div
            aria-hidden
            className="flex shrink-0 items-center justify-center bg-white"
            style={{ height: BAR * scale }}
          >
            <span className="h-[55%] w-[34%] rounded-full bg-ink" />
          </div>
          <div className="overflow-hidden" style={{ width: W * scale, height: H * scale }}>
            <iframe
              ref={frame}
              key={q.toString()}
              title={t("frameTitle")}
              src={`/t/preview?${q.toString()}`}
              style={{
                width: W,
                height: H,
                transform: `scale(${String(scale)})`,
                transformOrigin: "0 0",
              }}
              className="border-0"
            />
          </div>
        </div>
      </div>
      <p className="max-w-[300px] text-center text-[11px] text-muted">{t("note")}</p>
    </aside>
  );
}
