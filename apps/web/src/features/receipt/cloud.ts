/** Sends a rendered page to a cloud printer and follows it until the printer reports back (or gives up waiting). */
import type { PrintJobDto } from "@restaurant-platform/contracts";
import { staffApi } from "../../lib/api";
import { type RenderedJob, toBase64 } from "./render";

export type CloudPrintOutcome = "printed" | "failed" | "waiting";

export async function sendToCloudPrinter(
  printerId: string,
  job: RenderedJob,
  opts: { kind: "receipt" | "test"; receiptId?: string; onQueued?: () => void },
): Promise<{ outcome: CloudPrintOutcome; error: string | null }> {
  const created = await staffApi.send<PrintJobDto>("POST", `/printers/${printerId}/jobs`, {
    kind: opts.kind,
    receiptId: opts.receiptId ?? null,
    widthDots: job.widthDots,
    heightDots: job.heightDots,
    rasterDeflateBase64: toBase64(job.deflated),
  });
  opts.onQueued?.();
  // Printers poll every few seconds: follow the job for up to ~25 s.
  for (let i = 0; i < 25; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const s = await staffApi.get<PrintJobDto>(`/print-jobs/${created.id}`);
    if (s.status === "printed") return { outcome: "printed", error: null };
    if (s.status === "failed") return { outcome: "failed", error: s.error };
  }
  return { outcome: "waiting", error: null };
}
