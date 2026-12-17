/**
 * What happens on a terminal after a payment, and when a receipt is printed or reprinted.
 *
 * Rules enforced here (and again on the server):
 * - The payment is already committed when any of this runs; nothing here can change or repeat it.
 * - A drawer command is only sent for a drawer operation this terminal CLAIMED (once per operation, server-side).
 *   Cloud drawer commands are queued by the server at payment time; the page only watches them.
 * - Reprints go through `printReceipt` without a drawer: there is no way to pass one.
 * - The automatic print happens at most once per receipt (server: `already_auto_printed`).
 */
import type {
  DrawerOperationDto,
  DrawerPin,
  HardwareOpState,
  PaymentHardwareDto,
  PrinterDto,
  ReceiptDto,
  ReceiptPrintDto,
} from "@restaurant-platform/contracts";
import { ApiError } from "../../lib/api";
import type { RenderedJob, ReprintMark } from "../receipt/render";
import { type HardwareEnv, type HwResult, adapterFor } from "./adapters";

export interface FlowDeps extends HardwareEnv {
  render(receipt: ReceiptDto, paperMm: number, mark?: ReprintMark): Promise<RenderedJob>;
}

export type PrintOutcome =
  | { kind: "done"; print: ReceiptPrintDto; result: HwResult }
  /** The automatic print already happened (reload after payment): offer a reprint instead. */
  | { kind: "already_auto_printed" }
  /** Print-dialog printers: the page prints its own sheet (with the mark when `print.kind` is reprint). */
  | { kind: "dialog"; print: ReceiptPrintDto };

const SETTLED: readonly HardwareOpState[] = ["confirmed", "failed", "unknown"];

async function report(
  deps: FlowDeps,
  path: string,
  state: "sent" | "confirmed" | "failed" | "unknown",
  error: string | null = null,
): Promise<void> {
  // A report is diagnostics: losing one (network) must never stop the cashier.
  await deps.api.send("POST", path, { state, error }).catch(() => undefined);
}

/**
 * Prints a receipt on `printer` (null: this device's print dialog). The server decides original vs reprint, and the
 * image carries the reprint mark when it is one. `drawer` exists only for the sale flow below.
 */
export async function printReceipt(
  deps: FlowDeps,
  args: {
    receipt: ReceiptDto;
    printer: PrinterDto | null;
    auto: boolean;
    /** Return page for a maker's app. */
    callbackPath: string;
  },
  sale?: { drawerOperationId: string; pin: DrawerPin },
): Promise<PrintOutcome> {
  const adapter = adapterFor(deps, args.printer);
  let print: ReceiptPrintDto;
  try {
    print = await deps.api.send<ReceiptPrintDto>("POST", `/receipts/${args.receipt.id}/prints`, {
      channel: adapter.channel,
      printerId: args.printer?.id ?? null,
      auto: args.auto,
    });
  } catch (err) {
    if (err instanceof ApiError && err.code === "already_auto_printed")
      return { kind: "already_auto_printed" };
    throw err;
  }
  if (adapter.channel === "dialog" || !args.printer) return { kind: "dialog", print };

  const mark =
    print.kind === "reprint" ? { copyNo: print.copyNo, printedAt: print.createdAt } : undefined;
  let job: RenderedJob;
  try {
    job = await deps.render(args.receipt, args.printer.paperMm, mark);
  } catch {
    await report(deps, `/receipt-prints/${print.id}/report`, "failed", "render_failed");
    if (sale)
      await report(
        deps,
        `/drawer-operations/${sale.drawerOperationId}/report`,
        "failed",
        "render_failed",
      );
    return { kind: "done", print, result: { state: "failed", error: "render_failed" } };
  }
  if (adapter.channel === "device_app") {
    // The page is about to be left for the maker's app: record the hand-over first.
    await report(deps, `/receipt-prints/${print.id}/report`, "sent");
    if (sale) await report(deps, `/drawer-operations/${sale.drawerOperationId}/report`, "sent");
  }
  const result = await adapter.printReceipt({
    job,
    kind: "receipt",
    receiptId: args.receipt.id,
    receiptPrintId: print.id,
    ...(sale ? { drawer: sale.pin } : {}),
    callback: {
      path: args.callbackPath,
      receiptPrintId: print.id,
      drawerOperationId: sale?.drawerOperationId ?? null,
    },
  });
  if (adapter.channel === "serial") {
    const state = result.state === "sent" ? "sent" : "failed";
    await report(deps, `/receipt-prints/${print.id}/report`, state, result.error);
    if (sale)
      await report(
        deps,
        `/drawer-operations/${sale.drawerOperationId}/report`,
        state,
        result.error,
      );
  }
  return { kind: "done", print, result };
}

export interface SaleProgress {
  drawer: { state: HardwareOpState; error: string | null; operationId: string } | null;
  receipt: { state: HardwareOpState | "already_printed" | "dialog"; error: string | null } | null;
}

/**
 * After a payment on a registered terminal: open the drawer (cash only, decided by the server) and print the
 * receipt automatically, as far as the terminal's printer allows. A maker's app can only be opened from a tap, so
 * `tapped` must be true for device_app printers (the caller shows a button).
 */
export async function runSaleHardware(
  deps: FlowDeps,
  args: {
    hardware: PaymentHardwareDto;
    /** null: the sale issued no receipt (online orders): only the drawer is handled. */
    receipt: ReceiptDto | null;
    printer: PrinterDto | null;
    callbackPath: string;
    onProgress: (p: SaleProgress) => void;
  },
): Promise<SaleProgress> {
  const adapter = adapterFor(deps, args.printer);
  const progress: SaleProgress = { drawer: null, receipt: null };
  const emit = () => {
    args.onProgress({ ...progress });
  };
  const op: DrawerOperationDto | null = args.hardware.drawer;
  if (op) progress.drawer = { state: op.state, error: op.error, operationId: op.id };

  // Device-executed drawer: claim it first. Not claimed = someone already handled it: never send it again.
  let sale: { drawerOperationId: string; pin: DrawerPin } | undefined;
  if (op && op.channel !== "cloud") {
    const claim = await deps.api
      .send<{ claimed: boolean; operation: DrawerOperationDto }>(
        "POST",
        `/drawer-operations/${op.id}/claim`,
      )
      .catch(() => null);
    if (claim)
      progress.drawer = {
        state: claim.operation.state,
        error: claim.operation.error,
        operationId: op.id,
      };
    if (claim?.claimed) sale = { drawerOperationId: op.id, pin: claim.operation.pin };
    emit();
  }

  const watchCloudDrawer = async () => {
    if (!op || op.channel !== "cloud") return;
    const until = Date.now() + (deps.cloudFollowMs ?? 25_000);
    while (Date.now() < until) {
      await deps.sleep(1000);
      const cur = await deps.api
        .get<DrawerOperationDto>(`/drawer-operations/${op.id}`)
        .catch(() => null);
      if (!cur) continue;
      progress.drawer = { state: cur.state, error: cur.error, operationId: op.id };
      emit();
      if (SETTLED.includes(cur.state)) return;
    }
  };

  const drawerOnly = async (claimed: { drawerOperationId: string; pin: DrawerPin }) => {
    const path = `/drawer-operations/${claimed.drawerOperationId}/report`;
    if (adapter.channel === "device_app" && adapter.capabilities.drawerOnly)
      await report(deps, path, "sent"); // before the page is left for the maker's app
    const r = await adapter.openCashDrawer(claimed.pin, {
      path: args.callbackPath,
      drawerOperationId: claimed.drawerOperationId,
    });
    if (adapter.channel === "serial" || r.state === "failed")
      await report(deps, path, r.state === "sent" ? "sent" : "failed", r.error);
    progress.drawer = { state: r.state, error: r.error, operationId: claimed.drawerOperationId };
  };

  const printing = async () => {
    const receipt = args.receipt;
    if (!args.hardware.autoPrint || !receipt) {
      // Drawer only (no automatic receipt).
      if (sale) await drawerOnly(sale);
      emit();
      return;
    }
    const out = await printReceipt(
      deps,
      { receipt, printer: args.printer, auto: true, callbackPath: args.callbackPath },
      sale,
    );
    if (out.kind === "already_auto_printed") {
      progress.receipt = { state: "already_printed", error: null };
      if (sale) await drawerOnly(sale);
    } else if (out.kind === "dialog") {
      progress.receipt = { state: "dialog", error: null };
    } else {
      progress.receipt = { state: out.result.state, error: out.result.error };
      if (sale)
        progress.drawer = {
          state: out.result.state,
          error: out.result.error,
          operationId: sale.drawerOperationId,
        };
    }
    emit();
  };

  await Promise.all([watchCloudDrawer(), printing()]);
  return progress;
}

/**
 * Executes a manual / test / refund / recovery drawer operation the server just created for this terminal. Cloud:
 * only watch it (the server queued it). Device channels: claim it first; never send it if the claim fails.
 */
export async function executeDrawer(
  deps: FlowDeps,
  op: DrawerOperationDto,
  printer: PrinterDto | null,
  callbackPath: string,
): Promise<HwResult> {
  if (op.channel === "cloud") {
    const until = Date.now() + (deps.cloudFollowMs ?? 25_000);
    let cur = op;
    while (Date.now() < until && !SETTLED.includes(cur.state)) {
      await deps.sleep(1000);
      cur =
        (await deps.api.get<DrawerOperationDto>(`/drawer-operations/${op.id}`).catch(() => null)) ??
        cur;
    }
    return { state: cur.state, error: cur.error };
  }
  const claim = await deps.api.send<{ claimed: boolean; operation: DrawerOperationDto }>(
    "POST",
    `/drawer-operations/${op.id}/claim`,
  );
  if (!claim.claimed) return { state: claim.operation.state, error: claim.operation.error };
  const adapter = adapterFor(deps, printer);
  const path = `/drawer-operations/${op.id}/report`;
  if (adapter.channel === "device_app" && adapter.capabilities.drawerOnly)
    await report(deps, path, "sent");
  const r = await adapter.openCashDrawer(claim.operation.pin, {
    path: callbackPath,
    drawerOperationId: op.id,
  });
  if (adapter.channel === "serial" || r.state === "failed")
    await report(deps, path, r.state === "sent" ? "sent" : "failed", r.error);
  return r;
}
