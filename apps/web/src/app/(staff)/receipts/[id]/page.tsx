"use client";
/**
 * Printable receipt from the immutable receipt snapshot. The paper width (58 mm, 80 mm or custom) is chosen per
 * device and remembered; Print sends exactly one receipt-sized page to the printer picked in the print dialog.
 * `?print=1` (from checkout) opens the print dialog as soon as the receipt has loaded.
 */
import type { ReceiptDto } from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Banner, Button, Spinner } from "../../../../components/ui";
import { errorKey, staffApi } from "../../../../lib/api";
import {
  CUSTOM_MAX_MM,
  CUSTOM_MIN_MM,
  type PaperPreset,
  type PrinterSettings,
  clampMm,
  loadPrinterSettings,
  paperWidthMm,
  printReceiptElement,
  printableWidthMm,
  receiptFontPx,
  savePrinterSettings,
} from "../../../../features/receipt/printer";
import { formatDateTime, formatYen, pickSnapshotName, ratePercent } from "../../../../lib/format";

export default function ReceiptPage() {
  const { id } = useParams<{ id: string }>();
  const t = useTranslations();
  const locale = useLocale();
  const [receipt, setReceipt] = useState<ReceiptDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [printer, setPrinter] = useState<PrinterSettings | null>(null);
  const sheet = useRef<HTMLElement>(null);
  const [autoPrint, setAutoPrint] = useState(false);
  const printed = useRef(false);
  useEffect(() => {
    setPrinter(loadPrinterSettings());
    setAutoPrint(new URLSearchParams(window.location.search).get("print") === "1");
  }, []);
  const updatePrinter = (next: PrinterSettings) => {
    setPrinter(next);
    savePrinterSettings(next);
  };
  const paperMm = printer ? paperWidthMm(printer) : 80;
  const printableMm = printableWidthMm(paperMm);
  const print = () => {
    if (sheet.current) printReceiptElement(sheet.current, paperMm);
  };
  useEffect(() => {
    if (!autoPrint || !receipt || !printer || printed.current) return;
    // Print once, when everything has loaded; wait for the receipt to lay out at the chosen width first.
    const timer = setTimeout(() => {
      printed.current = true;
      print();
    }, 300);
    return () => clearTimeout(timer);
  }, [autoPrint, receipt, printer]);
  useEffect(() => {
    staffApi
      .get<ReceiptDto>(`/receipts/${id}`)
      .then(setReceipt)
      .catch((err: unknown) => {
        setError(t(errorKey(err)));
      });
  }, [id, t]);
  if (error)
    return (
      <div className="p-6">
        <Banner>{error}</Banner>
      </div>
    );
  if (!receipt) return <Spinner label={t("common.loading")} />;
  const b = receipt.body;
  return (
    <main className="flex min-h-full flex-col items-center gap-4 p-6">
      <div className="no-print flex w-full max-w-[520px] flex-col gap-3 rounded-[14px] border border-line bg-white p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-semibold">{t("receipt.paper")}</span>
          <div role="radiogroup" aria-label={t("receipt.paper")} className="flex gap-1.5">
            {(["58", "80", "custom"] as PaperPreset[]).map((p) => (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={printer?.paper === p}
                onClick={() => printer && updatePrinter({ ...printer, paper: p })}
                className={`h-10 rounded-full border px-4 text-[14px] font-semibold ${printer?.paper === p ? "border-ink bg-ink text-white" : "border-line text-ink-2"}`}
              >
                {p === "custom" ? t("receipt.paperCustom") : `${p}mm`}
              </button>
            ))}
          </div>
          {printer?.paper === "custom" && (
            <label className="flex items-center gap-1.5 text-[14px]">
              <input
                type="number"
                inputMode="numeric"
                min={CUSTOM_MIN_MM}
                max={CUSTOM_MAX_MM}
                defaultValue={printer.customMm}
                aria-label={t("receipt.customMm")}
                onBlur={(e) =>
                  updatePrinter({ ...printer, customMm: clampMm(Number(e.target.value)) })
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter")
                    updatePrinter({ ...printer, customMm: clampMm(Number(e.currentTarget.value)) });
                }}
                className="h-10 w-20 rounded-[10px] border border-line px-2 text-right"
              />
              mm
            </label>
          )}
        </div>
        <p className="text-[12px] text-muted">
          {t("receipt.printHint", { paper: paperMm, printable: printableMm })}
        </p>
        <div className="flex gap-2">
          <Link
            href="/tables"
            className="flex h-11 items-center rounded-[12px] border border-line bg-white px-4 font-semibold"
          >
            {t("checkout.backToTables")}
          </Link>
          <Button variant="dark" className="h-11 flex-1 px-5" onClick={print}>
            {t("receipt.print")}
          </Button>
        </div>
      </div>
      <article
        ref={sheet}
        data-receipt-sheet=""
        style={{
          width: `${String(paperMm)}mm`,
          paddingLeft: `${String((paperMm - printableMm) / 2)}mm`,
          paddingRight: `${String((paperMm - printableMm) / 2)}mm`,
          fontSize: `${String(receiptFontPx(printableMm))}px`,
        }}
        className="bg-white py-4 font-mono leading-relaxed break-words text-black shadow-sm print:py-1"
        aria-label={t("receipt.title")}
      >
        {b.restaurantName && <p className="text-center">{b.restaurantName}</p>}
        <h1 className="text-center text-[16px] font-bold">{b.locationName}</h1>
        {b.address && <p className="text-center text-[12px]">{b.address}</p>}
        {b.phone && <p className="text-center text-[12px]">TEL {b.phone}</p>}
        {b.header && <p className="text-center whitespace-pre-line">{b.header}</p>}
        <p className="mt-2 text-center">{t("receipt.title")}</p>
        <div className="mt-2 flex justify-between">
          <span>{formatDateTime(b.issuedAt, locale, b.timeZone)}</span>
          <span>{t("receipt.no", { no: receipt.receiptNo })}</span>
        </div>
        <p>
          {t("receipt.table", { name: b.tableName })} · #{String(b.slipNo).padStart(4, "0")}
        </p>
        <hr className="my-2 border-dashed border-black" />
        {b.lines.map((l, i) => (
          <div key={i}>
            <div className="flex justify-between">
              <span>{pickSnapshotName(l.nameJa, l.nameEn, locale)}</span>
              <span>{formatYen(l.lineTotalYen, locale)}</span>
            </div>
            <div className="pl-3 text-[11px]">
              {formatYen(l.unitPriceYen, locale)} × {l.quantity}
            </div>
          </div>
        ))}
        <hr className="my-2 border-dashed border-black" />
        <div className="flex justify-between">
          <span>{t("receipt.subtotal")}</span>
          <span>{formatYen(b.subtotalYen, locale)}</span>
        </div>
        {b.taxBreakdown.map((x) => (
          <div key={x.rateBp} className="flex justify-between text-[12px]">
            <span>
              {b.pricesIncludeTax
                ? t("receipt.taxIncluded", { rate: ratePercent(x.rateBp) })
                : t("receipt.tax", { rate: ratePercent(x.rateBp) })}
            </span>
            <span>{formatYen(x.taxYen, locale)}</span>
          </div>
        ))}
        <div className="mt-1 flex justify-between text-[16px] font-bold">
          <span>{t("receipt.total")}</span>
          <span>{formatYen(b.totalYen, locale)}</span>
        </div>
        <div className="flex justify-between">
          <span>{t("receipt.cash")}</span>
          <span>{formatYen(b.payment.amountReceivedYen, locale)}</span>
        </div>
        <div className="flex justify-between">
          <span>{t("receipt.change")}</span>
          <span>{formatYen(b.payment.changeYen, locale)}</span>
        </div>
        {b.footer && <p className="mt-3 text-center whitespace-pre-line">{b.footer}</p>}
        <p className="mt-3 text-center text-[10px] text-gray-500">{t("receipt.pendingSpec")}</p>
      </article>
    </main>
  );
}
