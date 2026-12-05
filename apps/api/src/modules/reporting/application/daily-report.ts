/**
 * Daily sales report of ONE branch and business date, built only from frozen records:
 *
 * - Collected sales = completed `payments` whose time falls in the business-day window. Each payment is counted once:
 *   a dine-in payment carries its receipt (1:1, `receipts.payment_id` UNIQUE); an online payment carries its online
 *   order (1:1, `online_orders.order_id` UNIQUE) and has no receipt. Nothing is counted from orders or receipts on
 *   their own, so there is no double counting between channels.
 * - Tax per rate comes from each transaction's frozen breakdown (receipt snapshot / `online_orders.tax_breakdown`),
 *   already rounded when it was charged. Here it is only added up and shown both with and without tax; no tax is
 *   recalculated (rules pending Q6).
 * - Unpaid work (open tables, unsettled online orders) is listed under `outstanding`, never as sales.
 * - Expected cash = confirmed opening float + cash collected (+ further cash entries in later phases).
 *
 * Read-only: callers decide whether the figures are a preliminary report or the snapshot of a close.
 */
import type {
  CashEntryDto,
  DailySalesReportDto,
  OutstandingOnlineOrderDto,
  OutstandingTableDto,
  TaxRateTotalsDto,
} from "@restaurant-platform/contracts";
import { sql } from "kysely";
import type { Tx } from "../../../infrastructure/database/db.js";
import { formatMinutes } from "../../../shared/time/zoned.js";
import { TERMINAL_STATUSES } from "../../online-orders/domain/status.js";
import { getBill } from "../../orders/index.js";
import type { BusinessDayRules } from "../domain/business-day.js";
import { businessDayWindow } from "../domain/business-day.js";

interface FrozenBreakdown {
  rateBp: number;
  baseYen: number;
  taxYen: number;
}

function isBreakdown(v: unknown): v is FrozenBreakdown[] {
  return (
    Array.isArray(v) &&
    v.every(
      (e) =>
        typeof e === "object" &&
        e !== null &&
        Number.isInteger((e as FrozenBreakdown).rateBp) &&
        Number.isInteger((e as FrozenBreakdown).baseYen) &&
        Number.isInteger((e as FrozenBreakdown).taxYen),
    )
  );
}

/** Effective opening float of a business day: the latest entry that no correction replaced. */
export async function cashEntriesOf(tx: Tx, businessDayId: string | null): Promise<CashEntryDto[]> {
  if (!businessDayId) return [];
  const rows = await tx
    .selectFrom("cash_movements as m")
    .innerJoin("users as u", "u.id", "m.recorded_by")
    .select([
      "m.id",
      "m.kind",
      "m.amount_yen",
      "m.reason",
      "m.supersedes_id",
      "u.display_name",
      "m.recorded_at",
    ])
    .where("m.business_day_id", "=", businessDayId)
    .orderBy("m.recorded_at")
    .orderBy("m.id")
    .execute();
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    amountYen: r.amount_yen,
    reason: r.reason,
    supersedesId: r.supersedes_id,
    recordedBy: r.display_name,
    recordedAt: r.recorded_at.toISOString(),
  }));
}

export function effectiveOpeningFloat(entries: readonly CashEntryDto[]): CashEntryDto | null {
  const replaced = new Set(entries.map((e) => e.supersedesId).filter((id) => id !== null));
  // Opening float is the only kind of cash entry so far (cash in/out will be added as further kinds).
  const current = entries.filter((e) => !replaced.has(e.id));
  return current.at(-1) ?? null;
}

const zero = () => ({ count: 0, amountYen: 0 });
/** Payment methods that put money in the drawer (only cash exists today). */
const CASH_METHODS: ReadonlySet<string> = new Set(["cash"]);

export async function buildDailyReport(
  tx: Tx,
  args: {
    locationId: string;
    businessDate: string;
    rules: BusinessDayRules;
    businessDayId: string | null;
    now: Date;
  },
): Promise<DailySalesReportDto> {
  const { locationId } = args;
  const { start, end } = businessDayWindow(args.businessDate, args.rules);

  // ------------------------------------------------------------ collected (payments in the window, each once)
  const payments = await tx
    .selectFrom("payments as p")
    .leftJoin("receipts as r", "r.payment_id", "p.id")
    .leftJoin("online_orders as oo", "oo.order_id", "p.order_id")
    .select([
      "p.id",
      "p.method",
      "p.amount_due_yen",
      "p.table_session_id",
      "p.order_id",
      "r.id as receipt_id",
      "r.body as receipt_body",
      "oo.fulfillment_type",
      "oo.tax_breakdown",
      "oo.prices_include_tax",
    ])
    .where("p.location_id", "=", locationId)
    .where("p.status", "=", "completed")
    .where("p.created_at", ">=", start)
    .where("p.created_at", "<", end)
    .execute();

  const channels = { dineIn: zero(), pickup: zero(), delivery: zero() };
  const methods = new Map<string, { count: number; amountYen: number }>();
  const byRate = new Map<number, TaxRateTotalsDto>();
  const modes = new Set<boolean>();
  let gross = 0;
  let tax = 0;
  let receipts = 0;
  let cashSales = 0;
  let integrityIssues = 0;

  for (const p of payments) {
    const amount = p.amount_due_yen;
    gross += amount;
    const m = methods.get(p.method) ?? zero();
    m.count += 1;
    m.amountYen += amount;
    methods.set(p.method, m);
    if (CASH_METHODS.has(p.method)) cashSales += amount;

    let breakdown: unknown = null;
    let inclusive: unknown = null;
    if (p.table_session_id !== null) {
      channels.dineIn.count += 1;
      channels.dineIn.amountYen += amount;
      if (p.receipt_id !== null) {
        receipts += 1;
        const body = p.receipt_body as { taxBreakdown?: unknown; pricesIncludeTax?: unknown };
        breakdown = body.taxBreakdown;
        inclusive = body.pricesIncludeTax;
      }
    } else if (p.fulfillment_type === "pickup" || p.fulfillment_type === "delivery") {
      channels[p.fulfillment_type].count += 1;
      channels[p.fulfillment_type].amountYen += amount;
      breakdown = p.tax_breakdown;
      inclusive = p.prices_include_tax;
    }
    // Every payment must match the breakdown it was charged with; anything else is a data problem to investigate.
    if (!isBreakdown(breakdown) || typeof inclusive !== "boolean") {
      integrityIssues += 1;
      continue;
    }
    modes.add(inclusive);
    let charged = 0;
    for (const e of breakdown) {
      const incl = inclusive ? e.baseYen : e.baseYen + e.taxYen;
      const t = byRate.get(e.rateBp) ?? {
        rateBp: e.rateBp,
        salesInclTaxYen: 0,
        salesExclTaxYen: 0,
        taxYen: 0,
      };
      t.salesInclTaxYen += incl;
      t.salesExclTaxYen += incl - e.taxYen;
      t.taxYen += e.taxYen;
      byRate.set(e.rateBp, t);
      tax += e.taxYen;
      charged += incl;
    }
    if (charged !== amount) integrityIssues += 1;
  }

  // ------------------------------------------------------------ voids and cancellations (never sales)
  const voids = await tx
    .selectFrom("order_items")
    .select([
      sql<string>`count(*)`.as("lines"),
      sql<string>`coalesce(sum(quantity), 0)`.as("qty"),
      sql<string>`coalesce(sum(line_total_yen), 0)`.as("amount"),
    ])
    .where("location_id", "=", locationId)
    .where("status", "=", "voided")
    .where("table_session_id", "is not", null)
    .where("voided_at", ">=", start)
    .where("voided_at", "<", end)
    .executeTakeFirstOrThrow();

  const onlineRow = (o: {
    id: string;
    order_no: number;
    fulfillment_type: "pickup" | "delivery";
    status: string;
    payment_status: string;
    scheduled_for: Date;
    total_yen: number;
  }): OutstandingOnlineOrderDto => ({
    onlineOrderId: o.id,
    orderNo: o.order_no,
    fulfillmentType: o.fulfillment_type,
    status: o.status,
    paymentStatus: o.payment_status,
    scheduledFor: o.scheduled_for.toISOString(),
    totalYen: o.total_yen,
  });
  const onlineColumns = [
    "id",
    "order_no",
    "fulfillment_type",
    "status",
    "payment_status",
    "scheduled_for",
    "total_yen",
  ] as const;

  const cancelled = await tx
    .selectFrom("online_orders")
    .select(onlineColumns)
    .where("location_id", "=", locationId)
    .where("status", "in", ["rejected", "cancelled"])
    .where("scheduled_for", ">=", start)
    .where("scheduled_for", "<", end)
    .orderBy("order_no")
    .execute();

  // ------------------------------------------------------------ outstanding (belongs to this day or earlier)
  const openSessions = await tx
    .selectFrom("table_sessions as s")
    .innerJoin("restaurant_tables as t", "t.id", "s.table_id")
    .select(["s.id", "s.slip_no", "s.status", "s.opened_at", "t.name as table_name"])
    .where("s.location_id", "=", locationId)
    .where("s.status", "<>", "closed")
    .where("s.opened_at", "<", end)
    .orderBy("s.opened_at")
    .execute();
  const tables: OutstandingTableDto[] = [];
  for (const s of openSessions) {
    const bill = await getBill(tx, locationId, s.id);
    tables.push({
      tableSessionId: s.id,
      tableName: s.table_name,
      slipNo: s.slip_no,
      status: s.status,
      openedAt: s.opened_at.toISOString(),
      totalYen: bill.totalYen,
    });
  }
  const unsettledOnline = await tx
    .selectFrom("online_orders")
    .select(onlineColumns)
    .where("location_id", "=", locationId)
    .where("scheduled_for", "<", end)
    .where((eb) =>
      eb.or([
        eb("status", "not in", [...TERMINAL_STATUSES]),
        eb.and([eb("status", "=", "delivered"), eb("payment_status", "=", "unpaid")]),
      ]),
    )
    .orderBy("scheduled_for")
    .orderBy("order_no")
    .execute();
  const onlineOrders = unsettledOnline.map(onlineRow);

  // ------------------------------------------------------------ cash
  const entries = await cashEntriesOf(tx, args.businessDayId);
  const opening = effectiveOpeningFloat(entries);
  const openingFloatYen = opening?.amountYen ?? null;

  const transactions = payments.length;
  return {
    businessDate: args.businessDate,
    timeZone: args.rules.timeZone,
    cutoff: formatMinutes(args.rules.cutoffMinutes),
    window: { start: start.toISOString(), end: end.toISOString() },
    generatedAt: args.now.toISOString(),
    pricesIncludeTax: modes.size === 0 ? null : modes.size > 1 ? "mixed" : modes.has(true),
    sales: {
      grossYen: gross,
      taxYen: tax,
      netYen: gross - tax,
      transactionCount: transactions,
      receiptCount: receipts,
      averageYen: transactions === 0 ? 0 : Math.floor(gross / transactions),
    },
    taxByRate: [...byRate.values()].sort((a, b) => b.rateBp - a.rateBp),
    channels,
    paymentMethods: [...methods.entries()]
      .map(([method, v]) => ({ method, ...v }))
      .sort((a, b) => a.method.localeCompare(b.method)),
    voids: {
      lineCount: Number(voids.lines),
      quantity: Number(voids.qty),
      amountYen: Number(voids.amount),
    },
    onlineCancellations: {
      count: cancelled.length,
      amountYen: cancelled.reduce((s, o) => s + o.total_yen, 0),
      refundRequired: cancelled
        .filter((o) => o.payment_status === "refund_required")
        .map(onlineRow),
    },
    outstanding: {
      tables,
      onlineOrders,
      count: tables.length + onlineOrders.length,
      // Money not collected yet: paid orders still waiting for handover are unresolved but owe nothing.
      amountYen:
        tables.reduce((s, t) => s + t.totalYen, 0) +
        onlineOrders
          .filter((o) => o.paymentStatus === "unpaid")
          .reduce((s, o) => s + o.totalYen, 0),
    },
    cash: {
      openingFloatYen,
      openingFloat: opening,
      cashSalesYen: cashSales,
      expectedYen: (openingFloatYen ?? 0) + cashSales,
    },
    integrityIssues,
  };
}
