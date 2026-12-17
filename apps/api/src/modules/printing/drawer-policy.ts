/**
 * When a payment opens the cash drawer (pure rules, no I/O).
 *
 * A payment opens the drawer only when it is COMPLETED and at least one of its tenders is completed cash with a
 * positive amount: so a split payment with a cash part opens it, a card / QR / e-money payment does not, and a failed
 * or cancelled payment never does. Today every payment is a single cash tender (payments.method is cash only); the
 * tender list is how card or QR tenders will plug in without changing this rule.
 */
import {
  type ConnectionCapabilities,
  type DrawerPin,
  type PaymentHardwareDto,
} from "@restaurant-platform/contracts";

export type TenderStatus = "completed" | "pending" | "failed" | "cancelled";

export interface Tender {
  /** `cash`, or a cashless method (card, qr, emoney, …). */
  method: string;
  amountYen: number;
  status: TenderStatus;
}

export interface PaymentForDrawer {
  status: "completed" | "pending" | "failed" | "cancelled";
  tenders: readonly Tender[];
}

export interface TerminalDrawerSettings {
  autoDrawer: boolean;
  /** Whether the receipt prints automatically (some connections can only open the drawer while printing). */
  autoPrint: boolean;
  drawerConnection: "none" | "printer";
  drawerPin: DrawerPin;
}

export type SaleDrawerDecision =
  { open: true } | { open: false; skipped: NonNullable<PaymentHardwareDto["drawerSkipped"]> };

/** True when the payment took cash that must go into the drawer. */
export function hasCompletedCash(payment: PaymentForDrawer): boolean {
  if (payment.status !== "completed") return false;
  return payment.tenders.some(
    (t) => t.method === "cash" && t.status === "completed" && t.amountYen > 0,
  );
}

/**
 * Whether the sale should open this terminal's drawer. `printer` is the capabilities of the terminal's receipt
 * printer connection (null: no printer), since the drawer hangs on the printer's drawer-kick port.
 */
export function saleDrawerDecision(
  payment: PaymentForDrawer,
  terminal: TerminalDrawerSettings,
  printer: ConnectionCapabilities | null,
): SaleDrawerDecision {
  if (!hasCompletedCash(payment)) return { open: false, skipped: "no_cash" };
  if (!terminal.autoDrawer) return { open: false, skipped: "auto_off" };
  if (terminal.drawerConnection === "none") return { open: false, skipped: "no_drawer" };
  if (!printer) return { open: false, skipped: "no_printer" };
  if (!printer.drawer || !printer.pins.includes(terminal.drawerPin))
    return { open: false, skipped: "unsupported" };
  if (!printer.drawerOnly && !terminal.autoPrint) return { open: false, skipped: "unsupported" };
  return { open: true };
}
