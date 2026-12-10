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
 */
import type { PrinterConnection } from "@restaurant-platform/contracts";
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

/** ESC/POS: initialise, the raster in GS v 0 blocks, feed, partial cut. */
export function receiptEscPos(job: RenderedJob): Uint8Array {
  const bytesPerRow = job.widthDots / 8;
  const parts: Uint8Array[] = [Uint8Array.of(0x1b, 0x40)];
  for (let y = 0; y < job.heightDots; y += 128) {
    const rows = Math.min(128, job.heightDots - y);
    parts.push(
      Uint8Array.of(
        0x1d,
        0x76,
        0x30,
        0,
        bytesPerRow & 0xff,
        bytesPerRow >> 8,
        rows & 0xff,
        rows >> 8,
      ),
      job.raster.subarray(y * bytesPerRow, (y + rows) * bytesPerRow),
    );
  }
  parts.push(Uint8Array.of(0x1b, 0x64, 4, 0x1d, 0x56, 0x42, 0));
  return concat(parts);
}

/** ePOS-Print XML: the raster as monochrome images (256-row elements), feed, cut, as the cloud route sends. */
export function receiptEposXml(job: RenderedJob): string {
  const bytesPerRow = job.widthDots / 8;
  const images: string[] = [];
  for (let y = 0; y < job.heightDots; y += 256) {
    const rows = Math.min(256, job.heightDots - y);
    const data = toBase64(job.raster.subarray(y * bytesPerRow, (y + rows) * bytesPerRow));
    images.push(
      `<image width="${String(job.widthDots)}" height="${String(rows)}" color="color_1" mode="mono">${data}</image>`,
    );
  }
  return `<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print"><text align="center"/>${images.join("")}<feed line="3"/><cut type="feed"/></epos-print>`;
}

const RESULT = "printed";
const pageUrl = () => `${window.location.origin}${window.location.pathname}`;
const back = (tag: string) => `${pageUrl()}?${RESULT}=${tag}`;
const e = encodeURIComponent;

/** The URL that opens the maker's app and prints `job` (`paperMm` 58 or 80). */
export function deviceLink(
  connection: DeviceConnection,
  job: RenderedJob,
  paperMm: number,
): string {
  switch (connection) {
    case "star_passprnt":
      return (
        `starpassprnt://v1/print/nopreview?back=${e(back("star"))}` +
        `&pdf=${e(toBase64(receiptPdf(job)))}&size=${String(job.widthDots)}&cut=partial&popup=disable`
      );
    case "sii_agent":
      return (
        `siiprintagent://1.0/print?CallbackSuccess=${e(back("sii-ok"))}&CallbackFail=${e(back("sii-fail"))}` +
        `&Format=pdf&Data=${e(toBase64(receiptPdf(job)))}&BtKeepConnect=always&ErrorDialog=yes&SelectOnError=yes` +
        `&PaperWidth=${String(paperMm)}&FitToWidth=yes&CutType=partial`
      );
    case "epson_tmassistant":
      return (
        `tmprintassistant://tmprintassistant.epson.com/print?ver=1&data-type=eposprintxml` +
        `&data=${e(receiptEposXml(job))}&success=${e(back("epson-ok"))}`
      );
    case "rawbt":
      return `intent:base64,${toBase64(receiptEscPos(job))}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`;
  }
}

export function openDeviceLink(url: string): void {
  window.location.href = url;
}

/** What a maker's app reported when it came back to this page (null when the page was not opened by one). */
export interface DeviceResult {
  ok: boolean;
  message: string | null;
}

export function readDeviceResult(): DeviceResult | null {
  const href = window.location.href;
  const tag = /[?&]printed=([a-z-]+)/.exec(href)?.[1];
  if (!tag) return null;
  const param = (name: string) => {
    const m = new RegExp(`[?&]${name}=([^&#?]*)`, "i").exec(href)?.[1];
    if (m === undefined) return null;
    try {
      return decodeURIComponent(m.replace(/\+/g, " "));
    } catch {
      return m;
    }
  };
  // Leave a clean address: reloading must not show the result again.
  window.history.replaceState(null, "", pageUrl());
  if (tag === "star") {
    const code = param("passprnt_code");
    return { ok: code === "0", message: code === "0" ? null : param("passprnt_message") };
  }
  if (tag === "sii-fail") return { ok: false, message: param("Message") ?? param("Code") };
  return { ok: true, message: null };
}
