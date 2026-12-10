/**
 * Receipt printer paper, remembered per device (each register has its own printer): 58 mm or 80 mm thermal roll,
 * or a custom width. Printing goes through the browser's print dialog, which talks to whatever printer the
 * device has installed (USB, network or Bluetooth thermal printers with their OS driver).
 */
export type PaperPreset = "58" | "80" | "custom";
export interface PrinterSettings {
  paper: PaperPreset;
  /** Paper width in mm when `paper` is "custom". */
  customMm: number;
}

export const CUSTOM_MIN_MM = 30;
export const CUSTOM_MAX_MM = 120;
const KEY = "rp.receiptPrinter.v1";
const DEFAULTS: PrinterSettings = { paper: "80", customMm: 76 };

export function loadPrinterSettings(): PrinterSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<PrinterSettings> | null;
    if (!raw) return DEFAULTS;
    const paper =
      raw.paper === "58" || raw.paper === "80" || raw.paper === "custom" ? raw.paper : "80";
    const customMm = clampMm(Number(raw.customMm));
    return { paper, customMm };
  } catch {
    return DEFAULTS;
  }
}

export function savePrinterSettings(s: PrinterSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* private mode: the choice just isn't remembered */
  }
}

export function clampMm(mm: number): number {
  if (!Number.isFinite(mm)) return DEFAULTS.customMm;
  return Math.min(CUSTOM_MAX_MM, Math.max(CUSTOM_MIN_MM, Math.round(mm)));
}

export function paperWidthMm(s: PrinterSettings): number {
  return s.paper === "58" ? 58 : s.paper === "80" ? 80 : clampMm(s.customMm);
}

/** Printable width: thermal heads do not reach the paper edges (58 mm → 48 mm, 80 mm → 72 mm). */
export function printableWidthMm(paperMm: number): number {
  if (paperMm === 58) return 48;
  if (paperMm === 80) return 72;
  return Math.max(24, paperMm - 8);
}

/** Base font size for the receipt text, scaled to the printable width (13 px on 72 mm). */
export function receiptFontPx(printableMm: number): number {
  return Math.min(14, Math.max(10, Math.round((printableMm / 72) * 13)));
}

/**
 * Prints `el` alone on a page exactly as wide as the paper and as long as the receipt, so roll printers feed and cut
 * at the end of the receipt instead of after an A4-length page.
 */
export function printReceiptElement(el: HTMLElement, paperMm: number): void {
  const heightMm = Math.ceil((el.scrollHeight * 25.4) / 96) + 8;
  const style = document.createElement("style");
  style.setAttribute("data-receipt-print", "");
  style.textContent = `
@page { size: ${String(paperMm)}mm ${String(heightMm)}mm; margin: 0; }
@media print {
  html, body { width: ${String(paperMm)}mm; margin: 0 !important; padding: 0 !important; background: #fff; }
  body * { visibility: hidden; }
  [data-receipt-sheet], [data-receipt-sheet] * { visibility: visible; }
  [data-receipt-sheet] { position: absolute; left: 0; top: 0; margin: 0 auto; box-shadow: none !important; }
}`;
  document.head.appendChild(style);
  const cleanup = () => {
    style.remove();
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  window.print();
  // Some browsers never fire afterprint; the style is harmless on screen but remove it anyway.
  setTimeout(cleanup, 60_000);
}
