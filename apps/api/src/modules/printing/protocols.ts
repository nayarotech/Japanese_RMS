/**
 * Wire formats of the cloud printers. Both print the queued 1-bit raster as an image, so every brand prints the
 * receipt exactly as the app laid it out (Japanese text included) without printer fonts or code pages.
 */
import sharp from "sharp";
import type { QueuedJob } from "./index.js";

/** Rows per <image> element: keeps each element small for the printer's buffer. */
const EPSON_CHUNK_ROWS = 256;

/**
 * Epson Server Direct Print: the response to a printer's "GetRequest" poll. ePOS-Print XML with the raster as
 * monochrome image data (MSB first, 1 = black, the same packing as the queue), then feed and cut.
 */
export function epsonPrintRequest(job: QueuedJob): string {
  return epsonEnvelope(
    job.id,
    job.kind === "drawer" ? epsonDrawerBody(job.pin) : epsonImageBody(job),
  );
}

/**
 * ePOS-Print XML `<pulse>`: drawer_1 = pin 2, drawer_2 = pin 5 of the drawer kick connector, 100 ms (Epson ePOS-Print
 * XML reference, "pulse"). Nothing is printed or fed.
 */
export function epsonDrawerBody(pin: "pin2" | "pin5"): string {
  const drawer = pin === "pin5" ? "drawer_2" : "drawer_1";
  return `<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">
<pulse drawer="${drawer}" time="pulse_100"/>
</epos-print>`;
}

function epsonImageBody(job: Extract<QueuedJob, { kind: "image" }>): string {
  const bytesPerRow = job.widthDots / 8;
  const images: string[] = [];
  for (let y = 0; y < job.heightDots; y += EPSON_CHUNK_ROWS) {
    const rows = Math.min(EPSON_CHUNK_ROWS, job.heightDots - y);
    const data = job.raster.subarray(y * bytesPerRow, (y + rows) * bytesPerRow).toString("base64");
    images.push(
      `<image width="${String(job.widthDots)}" height="${String(rows)}" color="color_1" mode="mono">${data}</image>`,
    );
  }
  return `<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">
<text align="center"/>
${images.join("\n")}
<feed line="3"/>
<cut type="feed"/>
</epos-print>`;
}

function epsonEnvelope(jobId: string, body: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<PrintRequestInfo Version="2.00">
<ePOSPrint>
<Parameter>
<devid>local_printer</devid>
<timeout>10000</timeout>
<printjobid>${jobId}</printjobid>
</Parameter>
<PrintData>
${body}
</PrintData>
</ePOSPrint>
</PrintRequestInfo>`;
}

/** Epson "SetResponse": per job, its id and whether it printed. */
export function parseEpsonResponse(
  xml: string,
): { jobId: string | null; ok: boolean; code: string | null }[] {
  const out: { jobId: string | null; ok: boolean; code: string | null }[] = [];
  for (const block of xml.split(/<ePOSPrint>/i).slice(1)) {
    const jobId = /<printjobid>\s*([^<\s]+)\s*<\/printjobid>/i.exec(block)?.[1] ?? null;
    const success = /success\s*=\s*"(true|false)"/i.exec(block)?.[1];
    const code = /code\s*=\s*"([^"]*)"/i.exec(block)?.[1] ?? null;
    out.push({ jobId, ok: success?.toLowerCase() === "true", code: code || null });
  }
  return out;
}

/**
 * Star CloudPRNT response headers for a job (CloudPRNT protocol guide, job GET response): a drawer job opens the
 * drawer before its (blank, one-dot) image and does not cut; a receipt explicitly never opens it, whatever the
 * printer's own default is.
 */
export function starJobHeaders(job: QueuedJob): Record<string, string> {
  return job.kind === "drawer"
    ? { "X-Star-CashDrawer": "start", "X-Star-Cut": "none" }
    : { "X-Star-CashDrawer": "none" };
}

/** Star CloudPRNT: the job as a PNG (8-bit grey; the printer dithers nothing because it is pure black/white). */
export async function starPng(job: QueuedJob): Promise<Buffer> {
  if (job.kind === "drawer")
    // The drawer rides on the job: a single white row (nothing visible is printed).
    return sharp(Buffer.alloc(8, 255), { raw: { width: 8, height: 1, channels: 1 } })
      .png()
      .toBuffer();
  const bytesPerRow = job.widthDots / 8;
  const grey = Buffer.alloc(job.widthDots * job.heightDots, 255);
  for (let y = 0; y < job.heightDots; y++) {
    for (let xb = 0; xb < bytesPerRow; xb++) {
      const byte = job.raster[y * bytesPerRow + xb] ?? 0;
      if (byte === 0) continue;
      for (let bit = 0; bit < 8; bit++) {
        if (byte & (0x80 >> bit)) grey[y * job.widthDots + xb * 8 + bit] = 0;
      }
    }
  }
  return sharp(grey, { raw: { width: job.widthDots, height: job.heightDots, channels: 1 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
}
