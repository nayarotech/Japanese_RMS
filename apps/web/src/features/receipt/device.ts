/**
 * Printing from the device through a printer maker's free app (as AirREGI-style POS apps do): the page hands the
 * rendered receipt to the app with a URL scheme; the app prints on the printer paired with this tablet/phone by
 * Bluetooth (or reached over LAN/USB) and, where the app supports it, comes back to the page with the result.
 *
 * - Star PassPRNT        (iPad / Android): PDF, `starpassprnt://v1/print/nopreview` (Star PassPRNT manual).
 * - SII URL Print Agent  (iPad / Android): PDF, `siiprintagent://1.0/print` (SII programmer's guide).
 * - Epson TM Print Assistant (iPad / Android): ePOS-Print XML, `tmprintassistant://tmprintassistant.epson.com/print`.
 * - RawBT                (Android only): raw ESC/POS raster bytes, Android intent URL.
 *
 * Every route prints the same 1-bit image the cloud printers get, so the receipt looks identical everywhere.
 *
 * Cash drawer (on the printer's drawer-kick port), per the makers' documentation:
 * - PassPRNT `drawer=ahead` (opens before printing; also allowed with nothing to print). No pin choice: drawer 1.
 * - TM Print Assistant: ePOS-Print XML `<pulse drawer="drawer_1|drawer_2">` in the data.
 * - SII URL Print Agent `Drawer=yes` (only together with a PDF to print).
 * - RawBT: ESC/POS `ESC p` in the raw bytes.
 * A drawer command is only added for a claimed drawer operation, never for a reprint.
 */
import type { DrawerPin, PrinterConnection } from "@restaurant-platform/contracts";
import { drawerBytes, receiptBytes } from "../hardware/escpos";
import { type RenderedJob, toBase64 } from "./render";

export type DeviceConnection = Extract<
  PrinterConnection,
  "star_passprnt" | "epson_tmassistant" | "sii_agent" | "rawbt"
>;

export function isDeviceConnection(c: PrinterConnection | undefined): c is DeviceConnection {
  return c === "star_passprnt" || c === "epson_tmassistant" || c === "sii_agent" || c === "rawbt";
}

const enc = new TextEncoder();
const concat = (parts: (Uint8Array | string)[]): Uint8Array => {
  const bytes = parts.map((p) => (typeof p === "string" ? enc.encode(p) : p));
  const out = new Uint8Array(bytes.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of bytes) {
    out.set(b, at);
    at += b.length;
  }
  return out;
};

/**
 * A one-page PDF holding the receipt image: 1-bit DeviceGray (Decode [1 0] because our rows use 1 = black), the
 * already-deflated rows as its FlateDecode stream, page sized to the image at the printer's 203 dpi.
 */
export function receiptPdf(job: RenderedJob): Uint8Array {
  const pt = (dots: number) => ((dots * 72) / 203.2).toFixed(2);
  const w = pt(job.widthDots);
  const h = pt(job.heightDots);
  const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
  const objects: (Uint8Array | string)[][] = [
    ["<< /Type /Catalog /Pages 2 0 R >>"],
    ["<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`,
    ],
    [
      `<< /Type /XObject /Subtype /Image /Width ${String(job.widthDots)} /Height ${String(job.heightDots)} /ColorSpace /DeviceGray /BitsPerComponent 1 /Decode [1 0] /Filter /FlateDecode /Length ${String(job.deflated.length)} >>\nstream\n`,
      job.deflated,
      "\nendstream",
    ],
    [`<< /Length ${String(content.length)} >>\nstream\n${content}\nendstream`],
  ];
  const parts: (Uint8Array | string)[] = ["%PDF-1.4\n"];
  let length = enc.encode("%PDF-1.4\n").length;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(length);
    const chunk = concat([`${String(i + 1)} 0 obj\n`, ...body, "\nendobj\n"]);
    parts.push(chunk);
    length += chunk.length;
  });
  const xref = [
    "xref\n",
    `0 ${String(objects.length + 1)}\n`,
    "0000000000 65535 f \n",
    ...offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`),
    `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(length)}\n%%EOF\n`,
  ].join("");
  parts.push(xref);
  return concat(parts);
}

/** ESC/POS: initialise, (drawer pulse), the raster in GS v 0 blocks, feed, partial cut. */
export function receiptEscPos(job: RenderedJob, drawer?: DrawerPin): Uint8Array {
  return receiptBytes(job, drawer ? { drawer } : {});
}

const eposPulse = (pin: DrawerPin) =>
  `<pulse drawer="${pin === "pin5" ? "drawer_2" : "drawer_1"}" time="pulse_100"/>`;

/** ePOS-Print XML: the raster as monochrome images (256-row elements), feed, cut, as the cloud route sends. */
export function receiptEposXml(job: RenderedJob, drawer?: DrawerPin): string {
  const bytesPerRow = job.widthDots / 8;
  const images: string[] = [];
  for (let y = 0; y < job.heightDots; y += 256) {
    const rows = Math.min(256, job.heightDots - y);
    const data = toBase64(job.raster.subarray(y * bytesPerRow, (y + rows) * bytesPerRow));
    images.push(
      `<image width="${String(job.widthDots)}" height="${String(rows)}" color="color_1" mode="mono">${data}</image>`,
    );
  }
  return `<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">${drawer ? eposPulse(drawer) : ""}<text align="center"/>${images.join("")}<feed line="3"/><cut type="feed"/></epos-print>`;
}

/** Where the maker's app returns, with the ids of what it was asked to do. */
export interface DeviceCallback {
  /** Path of the page to come back to (the receipt, or Settings for a test print). */
  path: string;
  receiptPrintId?: string | null;
  drawerOperationId?: string | null;
}

const e = encodeURIComponent;
function backUrl(cb: DeviceCallback, tag: string): string {
  const q = new URLSearchParams({ printed: tag });
  if (cb.receiptPrintId) q.set("rp", cb.receiptPrintId);
  if (cb.drawerOperationId) q.set("dop", cb.drawerOperationId);
  return `${window.location.origin}${cb.path}?${q.toString()}`;
}

/**
 * The URL that opens the maker's app and prints `job` (`paperMm` 58 or 80); with `drawer`, the drawer opens before
 * the receipt prints.
 */
export function deviceLink(
  connection: DeviceConnection,
  job: RenderedJob,
  paperMm: number,
  opts: { callback?: DeviceCallback; drawer?: DrawerPin } = {},
): string {
  const cb = opts.callback ?? { path: window.location.pathname };
  const back = (tag: string) => backUrl(cb, tag);
  switch (connection) {
    case "star_passprnt":
      return (
        `starpassprnt://v1/print/nopreview?back=${e(back("star"))}` +
        `&pdf=${e(toBase64(receiptPdf(job)))}&size=${String(job.widthDots)}&cut=partial&popup=disable` +
        (opts.drawer ? "&drawer=ahead" : "&drawer=off")
      );
    case "sii_agent":
      return (
        `siiprintagent://1.0/print?CallbackSuccess=${e(back("sii-ok"))}&CallbackFail=${e(back("sii-fail"))}` +
        `&Format=pdf&Data=${e(toBase64(receiptPdf(job)))}&BtKeepConnect=always&ErrorDialog=yes&SelectOnError=yes` +
        `&PaperWidth=${String(paperMm)}&FitToWidth=yes&CutType=partial&Drawer=${opts.drawer ? "yes" : "no"}`
      );
    case "epson_tmassistant":
      return (
        `tmprintassistant://tmprintassistant.epson.com/print?ver=1&data-type=eposprintxml` +
        `&data=${e(receiptEposXml(job, opts.drawer))}&success=${e(back("epson-ok"))}`
      );
    case "rawbt":
      return `intent:base64,${toBase64(receiptEscPos(job, opts.drawer))}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`;
  }
}

/** Opens only the drawer through the maker's app (nothing printed). SII's agent cannot: it always prints a PDF. */
export function deviceDrawerLink(
  connection: DeviceConnection,
  pin: DrawerPin,
  callback: DeviceCallback,
): string | null {
  const back = (tag: string) => backUrl(callback, tag);
  switch (connection) {
    case "star_passprnt":
      return `starpassprnt://v1/print/nopreview?back=${e(back("star"))}&drawer=ahead&popup=disable`;
    case "epson_tmassistant":
      return (
        `tmprintassistant://tmprintassistant.epson.com/print?ver=1&data-type=eposprintxml` +
        `&data=${e(`<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">${eposPulse(pin)}</epos-print>`)}` +
        `&success=${e(back("epson-ok"))}`
      );
    case "rawbt":
      return `intent:base64,${toBase64(drawerBytes(pin))}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`;
    case "sii_agent":
      return null;
  }
}

export function openDeviceLink(url: string): void {
  window.location.href = url;
}

/** What a maker's app reported when it came back to this page (null when the page was not opened by one). */
export interface DeviceResult {
  ok: boolean;
  message: string | null;
  receiptPrintId: string | null;
  drawerOperationId: string | null;
}

export function readDeviceResult(): DeviceResult | null {
  const href = window.location.href;
  const tag = /[?&]printed=([a-z-]+)/.exec(href)?.[1];
  if (!tag) return null;
  const uuidParam = (name: string) => {
    const v = new RegExp(`[?&]${name}=([0-9a-f-]{36})(?:[&#]|$)`, "i").exec(href)?.[1];
    return v ?? null;
  };
  const param = (name: string) => {
    const m = new RegExp(`[?&]${name}=([^&#?]*)`, "i").exec(href)?.[1];
    if (m === undefined) return null;
    try {
      return decodeURIComponent(m.replace(/\+/g, " "));
    } catch {
      return m;
    }
  };
  const ids = { receiptPrintId: uuidParam("rp"), drawerOperationId: uuidParam("dop") };
  // Leave a clean address: reloading must not show (or report) the result again.
  window.history.replaceState(null, "", `${window.location.origin}${window.location.pathname}`);
  if (tag === "star") {
    const code = param("passprnt_code");
    return { ok: code === "0", message: code === "0" ? null : param("passprnt_message"), ...ids };
  }
  if (tag === "sii-fail") return { ok: false, message: param("Message") ?? param("Code"), ...ids };
  return { ok: true, message: null, ...ids };
}
