/**
 * When a maker's app (PassPRNT, TM Print Assistant, SII URL Print Agent) returns to our page, its result is reported
 * for the receipt print and the drawer operation it carried. What may be claimed:
 * - success: the APP reports it executed the job (`confirmed` = acknowledged by the device side). It never proves
 *   that the drawer physically opened; staff check that by eye.
 * - failure of a combined print + drawer job: the print failed, but the drawer pulse goes BEFORE the print
 *   (PassPRNT `drawer=ahead`, `<pulse>` first) and may have fired, so the drawer is `unknown`, never `failed`.
 * - failure of a drawer-only job: `failed`.
 * The address is cleaned by `readDeviceResult`, so a reload never reports twice; the server also accepts each
 * operation's result only once, and only from the terminal that ran it.
 */
import type { DeviceResult } from "../receipt/device";

export interface ReturnReport {
  path: string;
  body: { state: "confirmed" | "failed" | "unknown"; error: string | null };
}

export function deviceReturnReports(back: DeviceResult): ReturnReport[] {
  const error = back.ok ? null : (back.message ?? "app_error").slice(0, 200);
  const out: ReturnReport[] = [];
  if (back.receiptPrintId)
    out.push({
      path: `/receipt-prints/${back.receiptPrintId}/report`,
      body: { state: back.ok ? "confirmed" : "failed", error },
    });
  if (back.drawerOperationId)
    out.push({
      path: `/drawer-operations/${back.drawerOperationId}/report`,
      body: {
        state: back.ok ? "confirmed" : back.receiptPrintId ? "unknown" : "failed",
        error,
      },
    });
  return out;
}

/** Reports a maker app's result (diagnostics: a lost report never stops the cashier). */
export async function reportDeviceReturn(
  api: { send<T>(method: "POST", path: string, body?: unknown): Promise<T> },
  back: DeviceResult,
): Promise<void> {
  await Promise.all(
    deviceReturnReports(back).map((r) => api.send("POST", r.path, r.body).catch(() => undefined)),
  );
}
