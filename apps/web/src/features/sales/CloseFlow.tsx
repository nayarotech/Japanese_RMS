"use client";
/**
 * Closing a business day, in four short steps:
 *   1 review  — the day's figures; refuses to go on while anything blocks the close (no opening float, unsettled
 *               tables/online orders, inconsistent records), listing each with a way to resolve it
 *   2 count   — expected cash shown; the counted total typed in (or counted by denomination)
 *   3 over/short — the difference, prominent; a reason is required unless it is zero
 *   4 confirm — summary, then the permanent close
 * The server recomputes everything: the screen sends only the counted cash, the expected cash it showed and the
 * reason. If the figures changed meanwhile the API refuses (409 report_changed) and the flow goes back to review with
 * the fresh figures. One Idempotency-Key per submitted content: a retry after a lost response replays the same close.
 */
import type { DailySalesViewDto } from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { Banner, Button, Dialog } from "../../components/ui";
import { ApiError, newIdempotencyKey, staffApi } from "../../lib/api";
import { formatTime, formatYen } from "../../lib/format";
import { TEXTAREA } from "../settings/common";
import { CashSummary } from "./CashPanel";
import { Outstanding } from "./ReportSections";
import { Discrepancy, Row, YenInput, digits, formatBusinessDate, salesError } from "./shared";

const DENOMINATIONS = [10000, 5000, 2000, 1000, 500, 100, 50, 10, 5, 1] as const;
const STEPS = ["review", "count", "difference", "confirm"] as const;

interface Closed {
  closeNo: number;
  closedAt: string;
  expectedCashYen: number;
  countedCashYen: number;
  discrepancyYen: number;
}

export function CloseFlow({
  view,
  reload,
  onClose,
}: {
  view: DailySalesViewDto;
  /** Fetches the day again (fresh figures); resolves when the screen shows them. */
  reload: () => Promise<void>;
  onClose: () => void;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const { report } = view;
  const tz = report.timeZone;
  const [step, setStep] = useState(0);
  const [counted, setCounted] = useState("");
  const [byDenomination, setByDenomination] = useState(false);
  const [pieces, setPieces] = useState<Record<number, string>>({});
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Closed | null>(null);
  const keys = useRef(new Map<string, string>());

  const expected = report.cash.expectedYen;
  const denominationTotal = DENOMINATIONS.reduce((s, d) => s + d * Number(pieces[d] || 0), 0);
  const countedYen = byDenomination ? denominationTotal : counted === "" ? null : Number(counted);
  const discrepancy = countedYen === null ? 0 : countedYen - expected;
  const needsReason = discrepancy !== 0;
  const reasonMissing = needsReason && reason.trim() === "";

  const blockers: string[] = [];
  if (view.status === "closed") blockers.push(t("sales.close.alreadyClosed"));
  if (report.cash.openingFloatYen === null) blockers.push(t("sales.close.needFloat"));
  if (report.integrityIssues > 0)
    blockers.push(t("sales.close.integrity", { count: report.integrityIssues }));

  const blocked = blockers.length > 0 || report.outstanding.count > 0;

  async function submit() {
    if (countedYen === null || reasonMissing) return;
    const body = {
      countedCashYen: countedYen,
      expectedCashYen: expected,
      ...(needsReason ? { discrepancyReason: reason.trim() } : {}),
    };
    const id = JSON.stringify([view.businessDate, body]);
    const key = keys.current.get(id) ?? newIdempotencyKey();
    keys.current.set(id, key);
    setBusy(true);
    setError(null);
    try {
      setDone(
        await staffApi.send<Closed>("POST", `/business-days/${view.businessDate}/close`, body, {
          idempotencyKey: key,
        }),
      );
    } catch (err) {
      setError(salesError(t, err));
      if (
        err instanceof ApiError &&
        [
          "report_changed",
          "unresolved_transactions",
          "opening_float_required",
          "business_day_closed",
          "report_inconsistent",
        ].includes(err.code)
      ) {
        await reload();
        setStep(0);
      }
    } finally {
      setBusy(false);
    }
  }

  const title = t("sales.close.title", { date: formatBusinessDate(view.businessDate, locale) });

  if (done)
    return (
      <Dialog wide title={title} onClose={onClose}>
        <div className="space-y-4" data-testid="close-done">
          <Banner tone="ok">
            <span className="text-[16px] font-bold">{t("sales.close.done")}</span>{" "}
            {t("sales.close.doneDetail", { time: formatTime(done.closedAt, locale, tz) })}
          </Banner>
          <div className="divide-y divide-line-soft">
            <Row label={t("sales.cash.expected")} value={formatYen(done.expectedCashYen, locale)} />
            <Row
              strong
              label={t("sales.cash.counted")}
              value={formatYen(done.countedCashYen, locale)}
            />
          </div>
          <Discrepancy yen={done.discrepancyYen} locale={locale} />
          <Button variant="dark" className="h-12 w-full" onClick={onClose}>
            {t("common.close")}
          </Button>
        </div>
      </Dialog>
    );

  const current = STEPS[step] ?? "review";
  return (
    <Dialog wide title={title} onClose={() => !busy && onClose()}>
      <ol
        className="mb-4 grid grid-cols-4 gap-1"
        aria-label={t("sales.close.step", { n: step + 1 })}
      >
        {STEPS.map((s, i) => (
          <li
            key={s}
            aria-current={i === step ? "step" : undefined}
            className={`border-t-[3px] pt-1 text-[12px] font-semibold ${
              i < step
                ? "border-ink text-ink-2"
                : i === step
                  ? "border-brand text-ink"
                  : "border-line text-muted"
            }`}
          >
            {i + 1}. {t(`sales.close.steps.${s}`)}
          </li>
        ))}
      </ol>
      {error && (
        <div className="mb-3">
          <Banner>{error}</Banner>
        </div>
      )}

      {current === "review" && (
        <div className="space-y-3">
          <p className="text-[14px] text-ink-2">{t("sales.close.reviewIntro")}</p>
          <div className="divide-y divide-line-soft rounded-[12px] border border-line px-3">
            <Row
              label={t("sales.summary.gross")}
              value={formatYen(report.sales.grossYen, locale)}
            />
            <Row
              label={t("sales.summary.transactions")}
              value={String(report.sales.transactionCount)}
            />
          </div>
          <div className="rounded-[12px] border border-line px-3">
            <CashSummary view={view} />
          </div>
          {blocked && (
            <div className="space-y-2" data-testid="close-blocked">
              <p className="text-[15px] font-bold text-brand-dark">{t("sales.close.blocked")}</p>
              {blockers.map((b) => (
                <Banner key={b}>{b}</Banner>
              ))}
              {report.outstanding.count > 0 && <Outstanding report={report} closed={false} />}
            </div>
          )}
          <Nav
            back={{ label: t("common.cancel"), onClick: onClose }}
            next={{ label: t("sales.close.next"), onClick: () => setStep(1), disabled: blocked }}
          />
        </div>
      )}

      {current === "count" && (
        <div className="space-y-3">
          <div className="flex items-baseline justify-between rounded-[12px] bg-panel px-4 py-3">
            <span className="text-[14px] font-semibold text-ink-2">{t("sales.cash.expected")}</span>
            <span className="text-[22px] font-bold tabular-nums" data-testid="close-expected">
              {formatYen(expected, locale)}
            </span>
          </div>
          <p className="text-[14px] text-ink-2">{t("sales.close.countIntro")}</p>
          <div>
            <p className="mb-1 text-[14px] font-semibold">{t("sales.close.countedLabel")}</p>
            <YenInput
              large
              autoFocus
              name="countedCash"
              label={t("sales.close.countedLabel")}
              value={byDenomination ? String(denominationTotal) : counted}
              readOnly={byDenomination}
              onChange={setCounted}
            />
          </div>
          <label className="flex min-h-11 items-center gap-3 text-[14px] font-medium">
            <input
              type="checkbox"
              className="size-5"
              checked={byDenomination}
              onChange={(e) => setByDenomination(e.target.checked)}
            />
            {t("sales.close.byDenomination")}
          </label>
          {byDenomination && (
            <div className="grid grid-cols-2 gap-2">
              {DENOMINATIONS.map((d) => (
                <label
                  key={d}
                  className="flex items-center gap-2 rounded-[10px] border border-line px-3"
                >
                  <span className="w-16 shrink-0 text-[14px] font-semibold tabular-nums">
                    {formatYen(d, locale)}
                  </span>
                  <span className="text-muted" aria-hidden>
                    ×
                  </span>
                  <input
                    inputMode="numeric"
                    aria-label={t("sales.close.pieces", { value: formatYen(d, locale) })}
                    value={pieces[d] ?? ""}
                    onChange={(e) =>
                      setPieces((p) => ({ ...p, [d]: digits(e.target.value).slice(0, 5) }))
                    }
                    className="h-11 w-full min-w-0 bg-transparent text-right text-[16px] tabular-nums outline-none"
                  />
                </label>
              ))}
            </div>
          )}
          <Nav
            back={{ label: t("common.back"), onClick: () => setStep(0) }}
            next={{
              label: t("sales.close.next"),
              onClick: () => setStep(2),
              disabled: countedYen === null,
            }}
          />
        </div>
      )}

      {current === "difference" && countedYen !== null && (
        <div className="space-y-3">
          <div className="divide-y divide-line-soft rounded-[12px] border border-line px-3">
            <Row label={t("sales.cash.expected")} value={formatYen(expected, locale)} />
            <Row strong label={t("sales.cash.counted")} value={formatYen(countedYen, locale)} />
          </div>
          <Discrepancy yen={discrepancy} locale={locale} />
          {needsReason && (
            <label className="block text-[14px] font-semibold">
              {t("sales.close.reason")}
              <span className="ml-2 text-[12px] font-normal text-muted">
                {t("sales.close.reasonHelp")}
              </span>
              <textarea
                name="discrepancyReason"
                rows={3}
                maxLength={500}
                value={reason}
                placeholder={t("sales.close.reasonPlaceholder")}
                onChange={(e) => setReason(e.target.value)}
                className={TEXTAREA}
              />
            </label>
          )}
          <Nav
            back={{ label: t("common.back"), onClick: () => setStep(1) }}
            next={{
              label: t("sales.close.next"),
              onClick: () => setStep(3),
              disabled: reasonMissing,
            }}
          />
        </div>
      )}

      {current === "confirm" && countedYen !== null && (
        <div className="space-y-3">
          <div className="divide-y divide-line-soft rounded-[12px] border border-line px-3">
            <Row
              label={t("sales.summary.gross")}
              value={formatYen(report.sales.grossYen, locale)}
            />
            <Row
              label={t("sales.summary.transactions")}
              value={String(report.sales.transactionCount)}
            />
            <Row
              label={t("sales.cash.openingFloat")}
              value={formatYen(report.cash.openingFloatYen ?? 0, locale)}
            />
            <Row label={t("sales.cash.expected")} value={formatYen(expected, locale)} />
            <Row strong label={t("sales.cash.counted")} value={formatYen(countedYen, locale)} />
          </div>
          <Discrepancy yen={discrepancy} locale={locale} />
          {needsReason && (
            <p className="text-[13px] text-ink-2">
              {t("sales.closed.reasonLabel", { reason: reason.trim() })}
            </p>
          )}
          <p className="rounded-[10px] bg-chip px-3 py-2 text-[13px] font-medium text-ink-2">
            {t("sales.close.confirmIntro")}
          </p>
          <Nav
            back={{ label: t("common.back"), onClick: () => setStep(2), disabled: busy }}
            next={{
              label: t("sales.close.submit"),
              onClick: () => void submit(),
              disabled: busy,
              brand: true,
            }}
          />
        </div>
      )}
    </Dialog>
  );
}

function Nav({
  back,
  next,
}: {
  back: { label: string; onClick: () => void; disabled?: boolean };
  next: { label: string; onClick: () => void; disabled?: boolean; brand?: boolean };
}) {
  return (
    <div className="grid grid-cols-2 gap-2 pt-2">
      <Button className="h-12" onClick={back.onClick} disabled={back.disabled}>
        {back.label}
      </Button>
      <Button
        variant={next.brand ? "brand" : "dark"}
        className="h-12"
        onClick={next.onClick}
        disabled={next.disabled}
      >
        {next.label}
      </Button>
    </div>
  );
}
