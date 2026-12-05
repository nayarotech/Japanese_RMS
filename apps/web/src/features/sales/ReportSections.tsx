"use client";
/** Read-only sections of the daily report. Every figure comes from the API (frozen records); nothing is recomputed here. */
import type { DailySalesReportDto } from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { formatTime, formatYen, ratePercent } from "../../lib/format";
import { Card, Row } from "./shared";

type Report = DailySalesReportDto;

export function SalesSummary({ report }: { report: Report }) {
  const t = useTranslations("sales.summary");
  const locale = useLocale();
  const s = report.sales;
  const mode =
    report.pricesIncludeTax === null
      ? null
      : report.pricesIncludeTax === "mixed"
        ? t("taxMixed")
        : report.pricesIncludeTax
          ? t("taxIncl")
          : t("taxExcl");
  return (
    <Card
      id="sales-summary"
      title={t("title")}
      aside={mode && <span className="text-[12px] font-semibold text-muted">{mode}</span>}
    >
      <p className="text-[13px] text-muted">{t("gross")}</p>
      <p className="text-[34px] leading-tight font-bold tabular-nums" data-testid="gross-sales">
        {formatYen(s.grossYen, locale)}
      </p>
      <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-3 border-t border-line-soft pt-3 sm:grid-cols-3">
        {(
          [
            ["net", formatYen(s.netYen, locale), "net-sales"],
            ["tax", formatYen(s.taxYen, locale), "tax-total"],
            ["transactions", String(s.transactionCount), "transaction-count"],
            ["receipts", String(s.receiptCount), "receipt-count"],
            ["average", formatYen(s.averageYen, locale), "average-sale"],
          ] as const
        ).map(([key, value, testId]) => (
          <div key={key}>
            <dt className="text-[12px] text-muted">{t(key)}</dt>
            <dd className="text-[18px] font-semibold tabular-nums" data-testid={testId}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-[12px] text-muted">{t("collectedNote")}</p>
    </Card>
  );
}

export function TaxByRate({ report }: { report: Report }) {
  const t = useTranslations("sales.taxByRate");
  const locale = useLocale();
  return (
    <Card id="tax-by-rate" title={t("title")}>
      {report.taxByRate.length === 0 ? (
        <p className="py-2 text-[14px] text-muted">{t("empty")}</p>
      ) : (
        <table className="w-full text-[14px]">
          <thead>
            <tr className="text-left text-[12px] text-muted">
              <th className="py-1 font-medium">{t("rate")}</th>
              <th className="py-1 text-right font-medium">{t("incl")}</th>
              <th className="py-1 text-right font-medium">{t("excl")}</th>
              <th className="py-1 text-right font-medium">{t("tax")}</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {report.taxByRate.map((r) => (
              <tr key={r.rateBp} className="border-t border-line-soft">
                <th scope="row" className="py-2 text-left font-semibold">
                  {t("rateValue", { rate: ratePercent(r.rateBp) })}
                </th>
                <td className="py-2 text-right">{formatYen(r.salesInclTaxYen, locale)}</td>
                <td className="py-2 text-right">{formatYen(r.salesExclTaxYen, locale)}</td>
                <td className="py-2 text-right font-semibold">{formatYen(r.taxYen, locale)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

export function ChannelsAndMethods({ report }: { report: Report }) {
  const t = useTranslations("sales");
  const locale = useLocale();
  const channels = (["dineIn", "pickup", "delivery"] as const).map((k) => ({
    key: k,
    ...report.channels[k],
  }));
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Card id="channels" title={t("channels.title")}>
        <div className="divide-y divide-line-soft">
          {channels.map((c) => (
            <Row
              key={c.key}
              label={t(`channels.${c.key}`)}
              sub={t("count", { count: c.count })}
              value={formatYen(c.amountYen, locale)}
              testId={`channel-${c.key}`}
            />
          ))}
        </div>
      </Card>
      <Card id="methods" title={t("methods.title")}>
        <div className="divide-y divide-line-soft">
          {report.paymentMethods.length === 0 ? (
            <Row label={t("methods.cash")} value={formatYen(0, locale)} />
          ) : (
            report.paymentMethods.map((m) => (
              <Row
                key={m.method}
                label={t.has(`methods.${m.method}`) ? t(`methods.${m.method}`) : m.method}
                sub={t("count", { count: m.count })}
                value={formatYen(m.amountYen, locale)}
                testId={`method-${m.method}`}
              />
            ))
          )}
        </div>
      </Card>
    </div>
  );
}

export function VoidsAndCancellations({ report }: { report: Report }) {
  const t = useTranslations("sales.voids");
  const tc = useTranslations("sales");
  const locale = useLocale();
  const { voids, onlineCancellations: oc } = report;
  return (
    <Card id="voids" title={t("title")}>
      <div className="divide-y divide-line-soft">
        <Row
          label={t("items")}
          sub={t("itemsDetail", { lines: voids.lineCount, qty: voids.quantity })}
          value={formatYen(voids.amountYen, locale)}
          testId="voided-amount"
        />
        <Row
          label={t("online")}
          sub={tc("count", { count: oc.count })}
          value={formatYen(oc.amountYen, locale)}
          testId="cancelled-online-amount"
        />
      </div>
      {oc.refundRequired.length > 0 && (
        <div className="mt-2 rounded-[10px] bg-amber-50 p-3 text-[13px] text-amber-900">
          <p className="font-semibold">
            {t("refundRequired")}:{" "}
            {oc.refundRequired
              .map((o) => `#${String(o.orderNo).padStart(4, "0")} ${formatYen(o.totalYen, locale)}`)
              .join("、")}
          </p>
          <p className="mt-1">{t("refundNote")}</p>
        </div>
      )}
      <p className="mt-2 text-[12px] text-muted">{t("note")}</p>
    </Card>
  );
}

/** Open tables and unfinished online orders of this day (or earlier): they block the close, with a way to each. */
export function Outstanding({ report, closed }: { report: Report; closed: boolean }) {
  const t = useTranslations();
  const locale = useLocale();
  const { outstanding: o, timeZone, window } = report;
  const earlier = (iso: string) => iso < window.start;
  if (closed && o.count === 0) return null;
  return (
    <Card
      id="outstanding"
      title={t("sales.outstanding.title")}
      aside={
        o.count > 0 && (
          <span className="text-[13px] font-semibold text-brand-dark tabular-nums">
            {t("sales.outstanding.uncollected")} {formatYen(o.amountYen, locale)}
          </span>
        )
      }
    >
      {o.count === 0 ? (
        <p className="py-1 text-[14px] text-ok" data-testid="outstanding-none">
          ✓ {t("sales.outstanding.none")}
        </p>
      ) : (
        <>
          <p
            role="alert"
            className="mb-2 rounded-[10px] bg-brand-tint px-3 py-2 text-[14px] font-semibold text-brand-dark"
          >
            {t("sales.outstanding.blocking", { count: o.count })}
          </p>
          <ul className="divide-y divide-line-soft" data-testid="outstanding-list">
            {o.tables.map((s) => (
              <li key={s.tableSessionId} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-semibold">
                    {t("sales.outstanding.table", { name: s.tableName, slip: s.slipNo })}
                  </p>
                  <p className="text-[12px] text-muted">
                    {t("sales.outstanding.openedAt", {
                      time: formatTime(s.openedAt, locale, timeZone),
                    })}
                    {earlier(s.openedAt) && ` · ${t("sales.outstanding.earlier")}`}
                  </p>
                </div>
                <span className="text-[15px] font-semibold tabular-nums">
                  {formatYen(s.totalYen, locale)}
                </span>
                <Link
                  href={`/pos/${s.tableSessionId}`}
                  className="flex h-11 items-center rounded-[10px] border border-line px-3 text-[13px] font-semibold whitespace-nowrap hover:bg-chip"
                >
                  {t("sales.outstanding.openBill")}
                </Link>
              </li>
            ))}
            {o.onlineOrders.map((x) => (
              <li key={x.onlineOrderId} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-semibold">
                    {t("sales.outstanding.online", { no: String(x.orderNo).padStart(4, "0") })}
                    <span className="ml-2 text-[12px] font-normal text-muted">
                      {t(`sales.channels.${x.fulfillmentType}`)} · {t(`onlineStatus.${x.status}`)} ·{" "}
                      {t(`paymentStatus.${x.paymentStatus}`)}
                    </span>
                  </p>
                  <p className="text-[12px] text-muted">
                    {t("sales.outstanding.scheduledFor", {
                      time: formatTime(x.scheduledFor, locale, timeZone),
                    })}
                    {earlier(x.scheduledFor) && ` · ${t("sales.outstanding.earlier")}`}
                  </p>
                </div>
                <span className="text-[15px] font-semibold tabular-nums">
                  {formatYen(x.totalYen, locale)}
                </span>
                <Link
                  href="/online"
                  className="flex h-11 items-center rounded-[10px] border border-line px-3 text-[13px] font-semibold whitespace-nowrap hover:bg-chip"
                >
                  {t("sales.outstanding.openOnline")}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
