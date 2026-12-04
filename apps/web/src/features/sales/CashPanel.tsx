"use client";
/**
 * Cash side of the day: opening float (confirm / audited correction), expected cash, and the close records.
 * The opening float is never changed silently: a correction is a new entry that names the one it replaces and needs a
 * reason; the API refuses a stale screen (409 opening_float_changed) instead of overwriting.
 */
import type { DailySalesViewDto } from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import type { FormSubmitEvent } from "../../lib/forms";
import { TEXTAREA } from "../settings/common";
import { Banner, Button, Dialog } from "../../components/ui";
import { staffApi } from "../../lib/api";
import { formatDateTime, formatTime, formatYen } from "../../lib/format";
import { Card, Discrepancy, Row, YenInput, salesError } from "./shared";

export function OpeningFloatCard({
  view,
  onChanged,
}: {
  view: DailySalesViewDto;
  onChanged: (message: string) => void;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const tz = view.report.timeZone;
  const current = view.report.cash.openingFloat;
  const editable = view.status === "open" && view.permissions.canClose;
  const [amount, setAmount] = useState(String(view.defaultOpeningFloatYen));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [correcting, setCorrecting] = useState(false);
  // Every opening-float entry of the day (the first confirmation and each correction), oldest first.
  const corrections = view.cashEntries;

  async function save(amountYen: number, reason: string | null): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await staffApi.send("PUT", `/business-days/${view.businessDate}/opening-float`, {
        amountYen,
        replacesId: current?.id ?? null,
        ...(reason ? { reason } : {}),
      });
      onChanged(t("sales.float.saved"));
      return true;
    } catch (err) {
      setError(salesError(t, err));
      // A stale screen (someone else confirmed/corrected it) is refreshed so the person sees the real amount.
      onChanged("");
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card id="opening-float" title={t("sales.float.title")}>
      {error && (
        <div className="mb-3">
          <Banner>{error}</Banner>
        </div>
      )}
      {current ? (
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p
              className="text-[26px] leading-tight font-bold tabular-nums"
              data-testid="opening-float"
            >
              {formatYen(current.amountYen, locale)}
            </p>
            <p className="text-[12px] text-muted">
              {t("sales.float.confirmedBy", {
                name: current.recordedBy,
                time: formatTime(current.recordedAt, locale, tz),
              })}
            </p>
          </div>
          {editable && (
            <Button className="h-11 px-4" onClick={() => setCorrecting(true)}>
              {t("sales.float.correct")}
            </Button>
          )}
        </div>
      ) : editable ? (
        <form
          onSubmit={(e: FormSubmitEvent) => {
            e.preventDefault();
            if (amount !== "") void save(Number(amount), null);
          }}
          className="space-y-2"
        >
          <p className="text-[13px] text-ink-2">{t("sales.float.help")}</p>
          <YenInput
            label={t("sales.float.amount")}
            value={amount}
            onChange={setAmount}
            name="openingFloat"
          />
          <p className="text-[12px] text-muted">
            {t("sales.float.prefilled", { amount: formatYen(view.defaultOpeningFloatYen, locale) })}
          </p>
          <Button
            type="submit"
            variant="dark"
            className="h-12 w-full"
            disabled={busy || amount === ""}
          >
            {t("sales.float.confirm")}
          </Button>
        </form>
      ) : (
        <p className="text-[14px] text-muted" data-testid="opening-float-missing">
          {t("sales.cash.notConfirmed")}
          {view.status === "open" && ` — ${t("sales.float.waiting")}`}
        </p>
      )}

      {corrections.length > 1 && (
        <details className="mt-3 text-[13px]">
          <summary className="cursor-pointer py-1 font-semibold text-ink-2">
            {t("sales.float.history")}
          </summary>
          <ol className="mt-1 space-y-1 text-muted">
            {corrections.map((e) => (
              <li key={e.id}>
                {t("sales.float.historyRow", {
                  amount: formatYen(e.amountYen, locale),
                  name: e.recordedBy,
                  time: formatDateTime(e.recordedAt, locale, tz),
                })}
                {e.reason && <span className="block pl-3 text-ink-2">{e.reason}</span>}
              </li>
            ))}
          </ol>
        </details>
      )}

      {correcting && current && (
        <CorrectFloatDialog
          initialYen={current.amountYen}
          busy={busy}
          error={error}
          onCancel={() => {
            setCorrecting(false);
            setError(null);
          }}
          onSave={(yen, reason) => {
            void save(yen, reason).then((ok) => ok && setCorrecting(false));
          }}
        />
      )}
    </Card>
  );
}

function CorrectFloatDialog({
  initialYen,
  busy,
  error,
  onCancel,
  onSave,
}: {
  initialYen: number;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSave: (yen: number, reason: string) => void;
}) {
  const t = useTranslations("sales.float");
  const tc = useTranslations("common");
  const [amount, setAmount] = useState(String(initialYen));
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const missingReason = reason.trim() === "";
  return (
    <Dialog title={t("correctTitle")} onClose={() => !busy && onCancel()}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!missingReason && amount !== "") onSave(Number(amount), reason.trim());
        }}
      >
        {error && <Banner>{error}</Banner>}
        <p className="text-[13px] text-ink-2">{t("correctHelp")}</p>
        <div>
          <p className="mb-1 text-[14px] font-medium">{t("newAmount")}</p>
          <YenInput
            label={t("newAmount")}
            value={amount}
            onChange={setAmount}
            name="correctedFloat"
          />
        </div>
        <label className="block text-[14px] font-medium">
          {t("reason")}
          <textarea
            name="floatReason"
            rows={2}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            aria-invalid={touched && missingReason}
            className={TEXTAREA}
          />
        </label>
        {touched && missingReason && (
          <p className="text-[13px] font-semibold text-brand-dark">{t("reasonRequired")}</p>
        )}
        <div className="grid grid-cols-2 gap-2 pt-1">
          <Button className="h-12" onClick={onCancel} disabled={busy}>
            {tc("cancel")}
          </Button>
          <Button type="submit" variant="brand" className="h-12" disabled={busy || amount === ""}>
            {t("save")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Opening float + cash sales = expected cash (the figure the close is counted against). */
export function CashSummary({ view }: { view: DailySalesViewDto }) {
  const t = useTranslations("sales.cash");
  const locale = useLocale();
  const c = view.report.cash;
  return (
    <div className="divide-y divide-line-soft">
      <Row
        label={t("openingFloat")}
        value={
          c.openingFloatYen === null ? t("notConfirmed") : formatYen(c.openingFloatYen, locale)
        }
      />
      <Row label={t("cashSales")} value={formatYen(c.cashSalesYen, locale)} testId="cash-sales" />
      <Row
        strong
        label={t("expected")}
        sub={t("expectedHelp")}
        value={formatYen(c.expectedYen, locale)}
        testId="expected-cash"
      />
    </div>
  );
}

/** The latest close of a closed day (prominent), then every earlier close and reopen, oldest first. */
export function CloseRecords({ view }: { view: DailySalesViewDto }) {
  const t = useTranslations("sales");
  const locale = useLocale();
  const tz = view.report.timeZone;
  const latest = view.closes.at(-1);
  if (!latest) return null;
  const showLatest = view.status === "closed" && latest.reopened === null;
  const history = showLatest ? view.closes.slice(0, -1) : view.closes;
  return (
    <>
      {showLatest && (
        <Card
          id="close-record"
          title={t("closed.title")}
          aside={
            <span className="text-[12px] text-muted">
              {t("closed.closeNo", { no: latest.closeNo })}
            </span>
          }
        >
          <p className="mb-2 text-[13px] text-muted">
            {t("closed.by", {
              name: latest.closedBy,
              time: formatDateTime(latest.closedAt, locale, tz),
            })}
          </p>
          <div className="divide-y divide-line-soft">
            <Row label={t("cash.openingFloat")} value={formatYen(latest.openingFloatYen, locale)} />
            <Row label={t("cash.expected")} value={formatYen(latest.expectedCashYen, locale)} />
            <Row
              strong
              label={t("cash.counted")}
              value={formatYen(latest.countedCashYen, locale)}
              testId="counted-cash"
            />
          </div>
          <div className="mt-2">
            <Discrepancy yen={latest.discrepancyYen} locale={locale} />
          </div>
          {latest.discrepancyReason && (
            <p className="mt-2 text-[13px] text-ink-2">
              {t("closed.reasonLabel", { reason: latest.discrepancyReason })}
            </p>
          )}
        </Card>
      )}
      {history.length > 0 && (
        <Card id="close-history" title={t("closed.history")}>
          <ol className="space-y-3" data-testid="close-history">
            {history.map((c) => (
              <li key={c.id} className="rounded-[10px] bg-panel p-3 text-[13px]">
                <p className="flex justify-between gap-2 font-semibold">
                  <span>{t("closed.closeNo", { no: c.closeNo })}</span>
                  <span className="tabular-nums">
                    {t("closed.gross")} {formatYen(c.grossSalesYen, locale)}
                  </span>
                </p>
                <p className="text-muted">
                  {t("closed.by", {
                    name: c.closedBy,
                    time: formatDateTime(c.closedAt, locale, tz),
                  })}
                </p>
                <p className="mt-1 tabular-nums text-ink-2">
                  {t("cash.expected")} {formatYen(c.expectedCashYen, locale)} / {t("cash.counted")}{" "}
                  {formatYen(c.countedCashYen, locale)}
                </p>
                <div className="mt-1">
                  <Discrepancy yen={c.discrepancyYen} locale={locale} size="sm" />
                </div>
                {c.discrepancyReason && (
                  <p className="mt-1 text-ink-2">
                    {t("closed.reasonLabel", { reason: c.discrepancyReason })}
                  </p>
                )}
                {c.reopened && (
                  <p className="mt-1 font-semibold text-amber-900">
                    {t("closed.reopened", {
                      name: c.reopened.by,
                      time: formatDateTime(c.reopened.at, locale, tz),
                      reason: c.reopened.reason,
                    })}
                  </p>
                )}
              </li>
            ))}
          </ol>
        </Card>
      )}
    </>
  );
}
