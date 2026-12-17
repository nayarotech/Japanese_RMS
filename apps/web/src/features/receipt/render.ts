/**
 * Renders a receipt into the 1-bit raster every printer route prints (cloud, maker apps, ESC/POS): drawn on a canvas at the printer's dot width with the
 * device's own Japanese fonts, then thresholded and packed (MSB first, 1 = black) and deflated for upload. Printing an
 * image means every printer brand shows the receipt exactly as laid out here, without printer fonts or code pages.
 */
import type { ReceiptDto } from "@restaurant-platform/contracts";
import { formatDateTime, formatYen, pickSnapshotName, ratePercent } from "../../lib/format";

type T = (key: string, values?: Record<string, string | number>) => string;

export type Block =
  | { kind: "center"; text: string; size: number; bold?: boolean }
  | { kind: "pair"; left: string; right: string; size: number; bold?: boolean; indent?: number }
  | { kind: "rule" }
  | { kind: "gap"; px: number };

/** Printer dots across the printable width (203 dpi): 58 mm → 384, 80 mm → 576. */
export function printableDots(paperMm: number): number {
  const mm = paperMm === 58 ? 48 : paperMm === 80 ? 72 : Math.max(24, paperMm - 8);
  return Math.min(1024, Math.floor((mm * 8) / 8) * 8);
}

/** Printed on every reprint: which copy it is and when it was printed (the original keeps its issue time). */
export interface ReprintMark {
  copyNo: number;
  printedAt: string;
}

/** The receipt's layout as text blocks (exported for tests: what will be drawn, before any canvas). */
export function receiptBlocks(
  receipt: ReceiptDto,
  t: T,
  locale: string,
  base: number,
  mark?: ReprintMark,
): Block[] {
  const b = receipt.body;
  const small = Math.round(base * 0.85);
  const out: Block[] = [];
  if (mark) {
    out.push({
      kind: "center",
      text: t("receipt.reprintMark"),
      size: Math.round(base * 1.3),
      bold: true,
    });
    out.push({ kind: "gap", px: base / 3 });
  }
  if (b.restaurantName) out.push({ kind: "center", text: b.restaurantName, size: base });
  out.push({ kind: "center", text: b.locationName, size: Math.round(base * 1.3), bold: true });
  if (b.address) out.push({ kind: "center", text: b.address, size: small });
  if (b.phone) out.push({ kind: "center", text: `TEL ${b.phone}`, size: small });
  if (b.header)
    for (const line of b.header.split("\n")) out.push({ kind: "center", text: line, size: small });
  out.push({ kind: "gap", px: base / 2 });
  out.push({ kind: "center", text: t("receipt.title"), size: Math.round(base * 1.15), bold: true });
  out.push({ kind: "gap", px: base / 3 });
  out.push({
    kind: "pair",
    left: formatDateTime(b.issuedAt, locale, b.timeZone),
    right: t("receipt.no", { no: receipt.receiptNo }),
    size: small,
  });
  out.push({
    kind: "pair",
    left: `${t("receipt.table", { name: b.tableName })} · #${String(b.slipNo).padStart(4, "0")}`,
    right: "",
    size: small,
  });
  out.push({ kind: "rule" });
  for (const l of b.lines) {
    out.push({
      kind: "pair",
      left: pickSnapshotName(l.nameJa, l.nameEn, locale),
      right: formatYen(l.lineTotalYen, locale),
      size: base,
    });
    out.push({
      kind: "pair",
      left: `${formatYen(l.unitPriceYen, locale)} × ${String(l.quantity)}`,
      right: "",
      size: small,
      indent: base,
    });
  }
  out.push({ kind: "rule" });
  out.push({
    kind: "pair",
    left: t("receipt.subtotal"),
    right: formatYen(b.subtotalYen, locale),
    size: base,
  });
  for (const x of b.taxBreakdown)
    out.push({
      kind: "pair",
      left: b.pricesIncludeTax
        ? t("receipt.taxIncluded", { rate: ratePercent(x.rateBp) })
        : t("receipt.tax", { rate: ratePercent(x.rateBp) }),
      right: formatYen(x.taxYen, locale),
      size: small,
    });
  out.push({ kind: "gap", px: base / 4 });
  out.push({
    kind: "pair",
    left: t("receipt.total"),
    right: formatYen(b.totalYen, locale),
    size: Math.round(base * 1.35),
    bold: true,
  });
  out.push({
    kind: "pair",
    left: t("receipt.cash"),
    right: formatYen(b.payment.amountReceivedYen, locale),
    size: base,
  });
  out.push({
    kind: "pair",
    left: t("receipt.change"),
    right: formatYen(b.payment.changeYen, locale),
    size: base,
  });
  if (b.footer) {
    out.push({ kind: "gap", px: base / 2 });
    for (const line of b.footer.split("\n")) out.push({ kind: "center", text: line, size: small });
  }
  if (mark) {
    out.push({ kind: "rule" });
    out.push({
      kind: "center",
      text: t("receipt.reprintNote", {
        copy: mark.copyNo,
        time: formatDateTime(mark.printedAt, locale, b.timeZone),
      }),
      size: small,
    });
  }
  return out;
}

/** A test page: shows the printer is reachable and the paper width is right. */
function testBlocks(t: T, name: string, widthDots: number, base: number): Block[] {
  return [
    { kind: "center", text: t("printers.testTitle"), size: Math.round(base * 1.3), bold: true },
    { kind: "gap", px: base / 2 },
    { kind: "center", text: name, size: base },
    { kind: "center", text: `${String(widthDots)} dots`, size: base },
    { kind: "rule" },
    { kind: "pair", left: "日本語テスト", right: "¥1,234", size: base },
    { kind: "pair", left: "ABC abc 123", right: "OK", size: base },
    { kind: "rule" },
    { kind: "center", text: new Date().toLocaleString(), size: Math.round(base * 0.85) },
  ];
}

const FONT =
  '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Yu Gothic", Meiryo, sans-serif';

/** Splits text into lines no wider than `max` px (character by character, which suits Japanese). */
function wrap(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const ch of Array.from(text)) {
    if (line && ctx.measureText(line + ch).width > max) {
      lines.push(line);
      line = ch.trimStart();
    } else line += ch;
  }
  lines.push(line);
  return lines;
}

function draw(blocks: Block[], width: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = 8000;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("canvas unavailable");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, canvas.height);
  ctx.fillStyle = "#000";
  ctx.textBaseline = "top";
  let y = 4;
  for (const b of blocks) {
    if (b.kind === "gap") {
      y += b.px;
      continue;
    }
    if (b.kind === "rule") {
      y += 6;
      for (let x = 0; x < width; x += 12) ctx.fillRect(x, y, 7, 2);
      y += 10;
      continue;
    }
    ctx.font = `${b.bold ? "700" : "400"} ${String(b.size)}px ${FONT}`;
    const lineH = Math.round(b.size * 1.35);
    if (b.kind === "center") {
      for (const line of wrap(ctx, b.text, width)) {
        ctx.fillText(line, Math.max(0, (width - ctx.measureText(line).width) / 2), y);
        y += lineH;
      }
      continue;
    }
    const indent = b.indent ?? 0;
    const rightW = b.right ? ctx.measureText(b.right).width : 0;
    const lines = wrap(ctx, b.left, width - indent - (rightW ? rightW + b.size : 0));
    lines.forEach((line, i) => {
      ctx.fillText(line, indent, y);
      if (i === 0 && b.right) ctx.fillText(b.right, width - rightW, y);
      y += lineH;
    });
  }
  const out = document.createElement("canvas");
  out.width = width;
  out.height = Math.min(canvas.height, Math.ceil(y + 8));
  out.getContext("2d")?.drawImage(canvas, 0, 0);
  return out;
}

/** Thresholds the canvas into packed 1-bit rows (1 = black). */
function pack(canvas: HTMLCanvasElement): Uint8Array {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const bytesPerRow = canvas.width / 8;
  const out = new Uint8Array(bytesPerRow * canvas.height);
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const i = (y * canvas.width + x) * 4;
      const lum =
        0.299 * (data[i] ?? 255) + 0.587 * (data[i + 1] ?? 255) + 0.114 * (data[i + 2] ?? 255);
      if (lum < 150) {
        const at = y * bytesPerRow + (x >> 3);
        out[at] = (out[at] ?? 0) | (0x80 >> (x & 7));
      }
    }
  }
  return out;
}

/** zlib (RFC 1950) deflate, as both the server's inflate and PDF FlateDecode expect. */
async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function toBase64(buf: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000)
    bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

export interface RenderedJob {
  widthDots: number;
  heightDots: number;
  /** Packed 1-bit rows, MSB first, 1 = black. */
  raster: Uint8Array;
  /** The same rows, zlib-deflated. */
  deflated: Uint8Array;
}

async function render(blocks: (base: number) => Block[], paperMm: number): Promise<RenderedJob> {
  const width = printableDots(paperMm);
  const base = width >= 500 ? 24 : 20;
  await document.fonts.ready;
  const canvas = draw(blocks(base), width);
  const raster = pack(canvas);
  return { widthDots: width, heightDots: canvas.height, raster, deflated: await deflate(raster) };
}

export function renderReceipt(
  receipt: ReceiptDto,
  t: T,
  locale: string,
  paperMm: number,
  mark?: ReprintMark,
) {
  return render((base) => receiptBlocks(receipt, t, locale, base, mark), paperMm);
}

export function renderTestPage(t: T, printerName: string, paperMm: number) {
  return render((base) => testBlocks(t, printerName, printableDots(paperMm), base), paperMm);
}
