"use client";
/**
 * レシート履歴 (receipt history). The branch's issued receipts, newest first, with how often each was printed.
 * Opening one leads to the receipt screen, where it is reprinted (marked 【再印刷】, audited, no payment, no drawer).
 * The manual cash drawer button sits here too, for staff who may open it on this registered terminal.
 */
import type { ReceiptHistoryItemDto, ReceiptHistoryResponse } from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { LangToggle } from "../../../../../components/LangToggle";
import { PageHeader } from "../../../../../components/PageHeader";
import { Badge, Banner, Button, Spinner } from "../../../../../components/ui";
import { useCurrentTerminal } from "../../../../../features/hardware/browser";
import { DrawerControl } from "../../../../../features/hardware/DrawerControl";
import { useStaff } from "../../../../../features/staff/StaffProvider";
import { errorKey, staffApi } from "../../../../../lib/api";
import { formatDateTime, formatYen } from "../../../../../lib/format";

export default function ReceiptHistoryPage() {
  const t = useTranslations();
  const locale = useLocale();
  const { can } = useStaff();
  const allowed = can("receipts.view");
  const { current: terminal } = useCurrentTerminal();
  const [rows, setRows] = useState<ReceiptHistoryItemDto[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (before: string | null) => {
      setBusy(true);
      try {
        const r = await staffApi.get<ReceiptHistoryResponse>(
          `/receipts?limit=30${before ? `&before=${encodeURIComponent(before)}` : ""}`,
        );
        setRows((prev) => (before && prev ? [...prev, ...r.receipts] : r.receipts));
        setCursor(r.nextCursor);
        setError(null);
      } catch (err) {
        setError(t(errorKey(err)));
      } finally {
        setBusy(false);
      }
    },
    [t],
  );

  useEffect(() => {
    if (allowed) void load(null);
  }, [allowed, load]);

  return (
    <>
      <PageHeader title={t("receipt.history")}>
        {terminal && <DrawerControl terminal={terminal} />}
        <LangToggle />
      </PageHeader>
      <section className="mx-auto w-full max-w-3xl p-4 sm:p-6">
        {!allowed ? (
          <Banner>{t("errors.forbidden")}</Banner>
        ) : (
          <>
            <p className="mb-3 text-[13px] text-muted">{t("receipt.historyHelp")}</p>
            {error && <Banner>{error}</Banner>}
            {rows === null ? (
              !error && <Spinner label={t("common.loading")} />
            ) : rows.length === 0 ? (
              <p className="text-[14px] text-muted">{t("receipt.empty")}</p>
            ) : (
              <ul className="divide-y divide-line-2 rounded-[14px] border border-line bg-white">
                {rows.map((r) => (
                  <li key={r.id}>
                    <Link
                      href={`/receipts/${r.id}`}
                      className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 hover:bg-chip focus-visible:outline-2"
                    >
                      <span className="w-20 font-bold tabular-nums">
                        {t("receipt.no", { no: r.receiptNo })}
                      </span>
                      <span className="text-[13px] text-muted tabular-nums">
                        {formatDateTime(r.issuedAt, locale)}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[14px]">{r.tableName}</span>
                      <span className="font-bold tabular-nums">
                        {formatYen(r.totalYen, locale)}
                      </span>
                      {r.printCount === 0 ? (
                        <Badge tone="neutral">{t("receipt.notPrinted")}</Badge>
                      ) : (
                        <Badge
                          tone={
                            r.lastPrintState === "failed" || r.lastPrintState === "unknown"
                              ? "brand"
                              : "neutral"
                          }
                        >
                          {t("receipt.printCount", { count: r.printCount })}
                          {r.lastPrintState && r.lastPrintState !== "confirmed"
                            ? ` · ${t(`hardware.states.${r.lastPrintState}`)}`
                            : ""}
                        </Badge>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {cursor && (
              <Button
                className="mt-3 h-11 w-full"
                disabled={busy}
                onClick={() => void load(cursor)}
              >
                {t("receipt.more")}
              </Button>
            )}
          </>
        )}
      </section>
    </>
  );
}
