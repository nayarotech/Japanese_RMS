"use client";
/**
 * Receipt from the immutable receipt snapshot, printed on a printer chosen INSIDE the app:
 * - a cloud printer from Settings → Printers (Epson / Star): the receipt is rendered to an image and queued; the
 *   printer collects it, so no print dialog appears and any device can print;
 * - a Bluetooth printer paired with this tablet (Star / Epson / Seiko / any printer on Android): the receipt image is
 *   handed to the maker's print app, which prints it and comes back here with the result;
 * - a printer set up as "other model", or "this device's print dialog": the browser prints one receipt-sized page at
 *   the printer's paper width (58 mm, 80 mm or custom, remembered per device).
 * `?print=1` (from checkout) prints on the branch's default printer as soon as the receipt has loaded (printing
 * through a device app needs a tap: browsers only open other apps from a tap).
 */
import {
  type PrinterDto,
  type PrintersResponse,
  type ReceiptDto,
  isCloudConnection,
} from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Banner, Button, Spinner } from "../../../../components/ui";
import { errorKey, staffApi } from "../../../../lib/api";
import { sendToCloudPrinter } from "../../../../features/receipt/cloud";
import {
  deviceLink,
  isDeviceConnection,
  openDeviceLink,
  readDeviceResult,
} from "../../../../features/receipt/device";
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
import { renderReceipt } from "../../../../features/receipt/render";
import { modelOf } from "../../../../features/settings/PrintersSection";
import { formatDateTime, formatYen, pickSnapshotName, ratePercent } from "../../../../lib/format";

const DEVICE = "device";

export default function ReceiptPage() {
  const { id } = useParams<{ id: string }>();
  const t = useTranslations();
  const locale = useLocale();
  const [receipt, setReceipt] = useState<ReceiptDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [device, setDevice] = useState<PrinterSettings | null>(null);
  const [printers, setPrinters] = useState<PrinterDto[] | null>(null);
  const [target, setTarget] = useState<string>(DEVICE);
  const [status, setStatus] = useState<{ tone: "ok" | "info" | "error"; text: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const sheet = useRef<HTMLElement>(null);
  const [autoPrint, setAutoPrint] = useState(false);
  const printed = useRef(false);
  useEffect(() => {
    setDevice(loadPrinterSettings());
    setAutoPrint(new URLSearchParams(window.location.search).get("print") === "1");
    const back = readDeviceResult();
    if (back)
      setStatus(
        back.ok
          ? { tone: "ok", text: t("printers.devicePrinted") }
          : { tone: "error", text: t("printers.deviceFailed", { reason: back.message ?? "" }) },
      );
    staffApi
      .get<PrintersResponse>("/printers")
      .then((r) => {
        setPrinters(r.printers);
        const def = r.printers.find((p) => p.isDefault);
        if (def) setTarget(def.id);
      })
      .catch(() => setPrinters([]));
    // Runs once on load; `t` is stable for the page's lifetime.
  }, []);
  const updateDevice = (next: PrinterSettings) => {
    setDevice(next);
    savePrinterSettings(next);
  };
  const chosen = printers?.find((p) => p.id === target) ?? null;
  const connection = chosen ? modelOf(chosen.model)?.connection : undefined;
  const cloud = isCloudConnection(connection);
  const viaApp = isDeviceConnection(connection);
  const paperMm = chosen ? chosen.paperMm : device ? paperWidthMm(device) : 80;
  const printableMm = printableWidthMm(paperMm);

  async function print() {
    if (!receipt) return;
    if (chosen && isDeviceConnection(connection)) {
      try {
        const job = await renderReceipt(receipt, (k, v) => t(k, v), locale, chosen.paperMm);
        setStatus({ tone: "info", text: t(`printers.opening.${connection}`) });
        openDeviceLink(deviceLink(connection, job, chosen.paperMm));
      } catch {
        setStatus({ tone: "error", text: t("printers.renderFailed") });
      }
      return;
    }
    if (!chosen || !cloud) {
      if (sheet.current) printReceiptElement(sheet.current, paperMm);
      return;
    }
    setBusy(true);
    setStatus({ tone: "info", text: t("printers.printing", { name: chosen.name }) });
    try {
      const job = await renderReceipt(receipt, (k, v) => t(k, v), locale, chosen.paperMm);
      const r = await sendToCloudPrinter(chosen.id, job, {
        kind: "receipt",
        receiptId: receipt.id,
      });
      setStatus(
        r.outcome === "printed"
          ? { tone: "ok", text: t("printers.printed", { name: chosen.name }) }
          : r.outcome === "failed"
            ? {
                tone: "error",
                text: t("printers.printFailed", { name: chosen.name, reason: r.error ?? "" }),
              }
            : { tone: "info", text: t("printers.printWaiting", { name: chosen.name }) },
      );
    } catch (err) {
      setStatus({
        tone: "error",
        text:
          err instanceof Error && !("status" in err)
            ? t("printers.renderFailed")
            : t(errorKey(err)),
      });
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!autoPrint || !receipt || !device || printers === null || printed.current) return;
    // Print once, when everything has loaded; wait for the receipt to lay out at the chosen width first.
    const timer = setTimeout(() => {
      printed.current = true;
      if (viaApp) setStatus({ tone: "info", text: t("printers.tapToPrint") });
      else void print();
    }, 300);
    return () => clearTimeout(timer);
    // `print` reads the latest state; re-running on its identity would print twice.
  }, [autoPrint, receipt, device, printers]);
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
        <label className="flex flex-wrap items-center gap-2 text-[14px] font-semibold">
          {t("printers.picker")}
          <select
            value={target}
            onChange={(e) => {
              setTarget(e.target.value);
              setStatus(null);
            }}
            className="h-11 min-w-0 flex-1 rounded-[10px] border border-line bg-white px-3 font-normal"
          >
            {(printers ?? []).map((p) => {
              const m = modelOf(p.model);
              return (
                <option key={p.id} value={p.id}>
                  {p.name} ({m?.name ?? p.model}, {p.paperMm}mm)
                  {isCloudConnection(m?.connection)
                    ? ` · ${p.online ? t("printers.online") : t("printers.neverConnected")}`
                    : isDeviceConnection(m?.connection)
                      ? ` · ${t(`printers.apps.${m.connection}`)}`
                      : ""}
                </option>
              );
            })}
            <option value={DEVICE}>{t("printers.pickerDevice")}</option>
          </select>
        </label>
        {target === DEVICE && device && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[14px] font-semibold">{t("receipt.paper")}</span>
            <div role="radiogroup" aria-label={t("receipt.paper")} className="flex gap-1.5">
              {(["58", "80", "custom"] as PaperPreset[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  role="radio"
                  aria-checked={device.paper === p}
                  onClick={() => updateDevice({ ...device, paper: p })}
                  className={`h-10 rounded-full border px-4 text-[14px] font-semibold ${device.paper === p ? "border-ink bg-ink text-white" : "border-line text-ink-2"}`}
                >
                  {p === "custom" ? t("receipt.paperCustom") : `${p}mm`}
                </button>
              ))}
            </div>
            {device.paper === "custom" && (
              <label className="flex items-center gap-1.5 text-[14px]">
                <input
                  type="number"
                  inputMode="numeric"
                  min={CUSTOM_MIN_MM}
                  max={CUSTOM_MAX_MM}
                  defaultValue={device.customMm}
                  aria-label={t("receipt.customMm")}
                  onBlur={(e) =>
                    updateDevice({ ...device, customMm: clampMm(Number(e.target.value)) })
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter")
                      updateDevice({ ...device, customMm: clampMm(Number(e.currentTarget.value)) });
                  }}
                  className="h-10 w-20 rounded-[10px] border border-line px-2 text-right"
                />
                mm
              </label>
            )}
          </div>
        )}
        {!cloud && !viaApp && (
          <p className="text-[12px] text-muted">
            {t("receipt.printHint", { paper: paperMm, printable: printableMm })}
          </p>
        )}
        {status && <Banner tone={status.tone}>{status.text}</Banner>}
        <div className="flex gap-2">
          <Link
            href="/tables"
            className="flex h-11 items-center rounded-[12px] border border-line bg-white px-4 font-semibold"
          >
            {t("checkout.backToTables")}
          </Link>
          <Button
            variant="dark"
            className="h-11 flex-1 px-5"
            disabled={busy}
            onClick={() => void print()}
          >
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
