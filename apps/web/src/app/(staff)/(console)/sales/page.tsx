"use client";
/**
 * 売上・締め (Sales & Close), Phase 3B.1. Daily sales of the session's branch for one business day (branch time zone
 * and cutoff, decided by the API), the opening float, and the day close / owner reopen.
 *   - Open day: live preliminary figures (refreshed on payments and order changes), closing for owner/manager.
 *   - Closed day: the immutable snapshot recorded at close, with every close and reopen.
 * Cashiers view only. Every rule is enforced by the API; the screen only hides what a role cannot do.
 */
import type { DailySalesViewDto, RealtimeEvent } from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { LangToggle } from "../../../../components/LangToggle";
import { PageHeader } from "../../../../components/PageHeader";
import { Badge, Banner, Button, Spinner } from "../../../../components/ui";
import { CashSummary, CloseRecords, OpeningFloatCard } from "../../../../features/sales/CashPanel";
import { CloseFlow } from "../../../../features/sales/CloseFlow";
import { ReopenDialog } from "../../../../features/sales/ReopenDialog";
import {
  ChannelsAndMethods,
  Outstanding,
  SalesSummary,
  TaxByRate,
  VoidsAndCancellations,
} from "../../../../features/sales/ReportSections";
import { Card, formatBusinessDate, salesError, shiftDate } from "../../../../features/sales/shared";
import { useStaff } from "../../../../features/staff/StaffProvider";
import { staffApi } from "../../../../lib/api";
import { formatDateTime, formatTime } from "../../../../lib/format";
import { useRealtime } from "../../../../lib/realtime";

const EVENTS: RealtimeEvent[] = [
  "table.session.opened",
  "table.session.updated",
  "table.session.closed",
  "checkout.completed",
  "order.updated",
  "online.order.created",
  "online.order.rejected",
  "online.order.cancelled",
  "online.order.delivered",
  "online.order.completed",
  "online.order.payment_recorded",
];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export default function SalesPage() {
  return (
    <Suspense>
      <SalesScreen />
    </Suspense>
  );
}

function SalesScreen() {
  const t = useTranslations();
  const locale = useLocale();
  const { can } = useStaff();
  const router = useRouter();
  const pathname = usePathname();
  const param = useSearchParams().get("date");
  const requested = param && DATE.test(param) ? param : null;
  const [view, setView] = useState<DailySalesViewDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: "ok" | "info" } | null>(null);
  const [dialog, setDialog] = useState<"close" | "reopen" | null>(null);
  const allowed = can("sales.view");
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const v = await staffApi.get<DailySalesViewDto>(
        `/sales/daily${requested ? `?date=${requested}` : ""}`,
      );
      if (mine !== seq.current) return; // a newer request (another date) won
      setView(v);
      setError(null);
    } catch (err) {
      if (mine === seq.current) setError(salesError(t, err));
    }
  }, [requested, t]);
  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load]);
  // Live preliminary figures; paused while a dialog is open (the close re-checks on the server anyway).
  useRealtime(EVENTS, () => void load(), allowed && view?.status === "open" && dialog === null);

  const go = (date: string) => {
    setNotice(null);
    setView((v) => (v && v.businessDate === date ? v : null));
    router.replace(`${pathname}?date=${date}`);
  };

  if (!allowed)
    return (
      <>
        <PageHeader title={t("sales.title")} />
        <section className="p-6">
          <Banner>{t("errors.forbidden")}</Banner>
        </section>
      </>
    );

  const report = view?.report;
  const tz = report?.timeZone;
  const latestClose = view?.closes.at(-1) ?? null;
  const unclosed =
    view?.recentDays.filter((d) => d.status === "open" && d.businessDate < view.today) ?? [];

  return (
    <>
      <PageHeader
        title={
          <span className="flex items-center gap-3">
            {t("sales.title")}
            {view && (
              <span data-testid="day-status">
                <Badge tone={view.status === "closed" ? "dark" : "neutral"}>
                  {view.status === "closed" ? t("sales.statusClosed") : t("sales.statusOpen")}
                </Badge>
              </span>
            )}
          </span>
        }
      >
        {can("receipts.view") && (
          <Link
            href="/sales/receipts"
            className="no-print text-[14px] font-semibold underline underline-offset-4"
          >
            {t("receipt.history")}
          </Link>
        )}
        <LangToggle />
      </PageHeader>

      {/* Business-day picker: dates are the branch's business days, never the device's calendar day. */}
      <div className="no-print flex shrink-0 flex-wrap items-center gap-2 border-b border-line-2 bg-white px-4 py-2 sm:px-6">
        <span className="mr-1 text-[13px] font-semibold text-muted">{t("sales.businessDay")}</span>
        <Button
          className="size-11 text-[20px]"
          aria-label={t("sales.prevDay")}
          disabled={!view}
          onClick={() => view && go(shiftDate(view.businessDate, -1))}
        >
          ‹
        </Button>
        <label className="relative flex h-11 min-w-52 items-center justify-center rounded-[12px] border border-line bg-white px-3 text-[15px] font-bold">
          <span data-testid="business-date" aria-hidden>
            {view ? formatBusinessDate(view.businessDate, locale) : "—"}
          </span>
          <input
            type="date"
            aria-label={t("sales.pickDate")}
            value={view?.businessDate ?? ""}
            max={view?.today}
            onChange={(e) => DATE.test(e.target.value) && go(e.target.value)}
            className="absolute inset-0 cursor-pointer opacity-0"
          />
        </label>
        <Button
          className="size-11 text-[20px]"
          aria-label={t("sales.nextDay")}
          disabled={!view || view.businessDate >= view.today}
          onClick={() => view && go(shiftDate(view.businessDate, 1))}
        >
          ›
        </Button>
        <Button
          className="h-11 px-4"
          disabled={!view || view.businessDate === view.today}
          onClick={() => view && go(view.today)}
        >
          {t("sales.today")}
        </Button>
        {unclosed.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 sm:ml-2">
            <span className="text-[12px] font-semibold text-amber-900">
              {t("sales.unclosedDays")}
            </span>
            {unclosed.slice(0, 5).map((d) => (
              <button
                key={d.businessDate}
                type="button"
                onClick={() => go(d.businessDate)}
                className="h-9 rounded-full border border-amber-300 bg-amber-50 px-3 text-[13px] font-semibold text-amber-900"
              >
                {formatBusinessDate(d.businessDate, locale, true)}
              </button>
            ))}
          </div>
        )}
        <Button className="ml-auto h-11 px-4" onClick={() => void load()} disabled={!view}>
          {t("sales.refresh")}
        </Button>
      </div>

      <section className="min-h-0 flex-1 overflow-y-auto bg-canvas p-4 sm:p-6">
        {error && (
          <div className="mb-4 flex items-center gap-3">
            <div className="flex-1">
              <Banner>{error}</Banner>
            </div>
            <Button className="h-11 px-4" onClick={() => void load()}>
              {t("common.retry")}
            </Button>
          </div>
        )}
        {notice && (
          <div className="mb-4">
            <Banner tone={notice.tone}>{notice.text}</Banner>
          </div>
        )}
        {!view || !report || !tz ? (
          !error && <Spinner label={t("common.loading")} />
        ) : (
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
            <div className="space-y-4">
              <p className="rounded-[12px] bg-white px-4 py-3 text-[13px] text-ink-2 ring-1 ring-line">
                <span className="font-semibold">
                  {view.status === "closed" && latestClose
                    ? t("sales.closedNote", {
                        name: latestClose.closedBy,
                        time: formatDateTime(latestClose.closedAt, locale, tz),
                      })
                    : `${t("sales.preliminary")} — ${t("sales.preliminaryNote", {
                        time: formatTime(report.generatedAt, locale, tz),
                      })}`}
                </span>
                <span className="mt-0.5 block text-muted">
                  {t("sales.window", {
                    start: formatDateTime(report.window.start, locale, tz),
                    end: formatDateTime(report.window.end, locale, tz),
                  })}
                </span>
              </p>
              {view.status === "open" && <Outstanding report={report} closed={false} />}
              <SalesSummary report={report} />
              <TaxByRate report={report} />
              <ChannelsAndMethods report={report} />
              <VoidsAndCancellations report={report} />
            </div>

            <div className="space-y-4 lg:sticky lg:top-0">
              {view.status === "closed" ? (
                <>
                  <CloseRecords view={view} />
                  <Banner tone="info">{t("sales.closed.locked")}</Banner>
                  {view.permissions.canReopen && (
                    <Button
                      className="h-12 w-full"
                      onClick={() => {
                        setNotice(null);
                        setDialog("reopen");
                      }}
                    >
                      {t("sales.reopen.button")}
                    </Button>
                  )}
                  <OpeningFloatCard
                    key={view.businessDate}
                    view={view}
                    onChanged={() => void load()}
                  />
                </>
              ) : (
                <>
                  <OpeningFloatCard
                    key={view.businessDate}
                    view={view}
                    onChanged={(message) => {
                      if (message) setNotice({ text: message, tone: "ok" });
                      void load();
                    }}
                  />
                  <Card id="cash" title={t("sales.cash.title")}>
                    <CashSummary view={view} />
                    {view.permissions.canClose ? (
                      <Button
                        variant="brand"
                        className="mt-3 h-14 w-full text-[16px]"
                        onClick={() => {
                          setNotice(null);
                          // The flow starts from the latest figures.
                          void load().then(() => setDialog("close"));
                        }}
                      >
                        {t("sales.close.start")}
                      </Button>
                    ) : (
                      <p className="mt-3 rounded-[10px] bg-chip px-3 py-2 text-[13px] text-ink-2">
                        {t("sales.viewOnly")}
                      </p>
                    )}
                  </Card>
                  <CloseRecords view={view} />
                </>
              )}
            </div>
          </div>
        )}
      </section>

      {dialog === "close" && view && (
        <CloseFlow
          view={view}
          reload={load}
          onClose={() => {
            setDialog(null);
            void load();
          }}
        />
      )}
      {dialog === "reopen" && view && (
        <ReopenDialog
          view={view}
          onCancel={() => setDialog(null)}
          onReopened={() => {
            setDialog(null);
            setNotice({ text: t("sales.reopen.done"), tone: "ok" });
            void load();
          }}
          onStale={(message) => {
            setDialog(null);
            setNotice({ text: message, tone: "info" });
            void load();
          }}
        />
      )}
    </>
  );
}
