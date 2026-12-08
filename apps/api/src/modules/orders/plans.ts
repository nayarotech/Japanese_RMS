/**
 * Plans running on a dining session (食べ放題 / 飲み放題 / コース).
 *
 * Staff start a plan on a table: its price per person x persons is added to the bill as ONE order line
 * (line_kind 'plan', no kitchen ticket), and from then on:
 * - guests see and can order ONLY the plan's items, at ¥0;
 * - staff can still add anything; plan items are ¥0, other items keep their price;
 * - from `last_order_at` guests see the ラストオーダー warning; at `ends_at` guest ordering locks (server-enforced).
 *
 * Time states are derived from the server clock, never stored, so no background job is needed.
 */
import { sql } from "kysely";
import type { Tx } from "../../infrastructure/database/db.js";
import { nextCounter } from "../../infrastructure/database/db.js";
import { appendOutbox } from "../../infrastructure/events/outbox.js";
import { Errors } from "../../shared/errors/app-error.js";
import type { StaffContext } from "../../shared/types/access-context.js";
import { recordAudit } from "../audit/index.js";
import { assertBusinessDayOpen } from "../reporting/business-day-guard.js";
import { assertAcceptsOrders, lockSession } from "../tables/index.js";

export type PlanPhase = "running" | "last_order" | "ended";

export interface SessionPlanView {
  id: string;
  planId: string;
  name: { ja: string; en: string | null };
  pricePerPersonYen: number;
  persons: number;
  taxRateBp: number;
  startedAt: Date;
  lastOrderAt: Date;
  endsAt: Date;
  /** Derived from the server clock at read time. */
  phase: PlanPhase;
  version: number;
  /** Menu items included at ¥0. */
  itemIds: string[];
}

export function planPhase(p: { lastOrderAt: Date; endsAt: Date }, now: Date): PlanPhase {
  if (now >= p.endsAt) return "ended";
  if (now >= p.lastOrderAt) return "last_order";
  return "running";
}

/** The session's current plan (running or time over), or null. Cancelled / replaced plans are ignored. */
export async function getSessionPlan(
  tx: Tx,
  tableSessionId: string,
  now: Date,
): Promise<SessionPlanView | null> {
  const p = await tx
    .selectFrom("table_session_plans")
    .selectAll()
    .where("table_session_id", "=", tableSessionId)
    .where("status", "=", "active")
    .executeTakeFirst();
  if (!p) return null;
  const items = await tx
    .selectFrom("menu_plan_items")
    .select("menu_item_id")
    .where("plan_id", "=", p.plan_id)
    .execute();
  return {
    id: p.id,
    planId: p.plan_id,
    name: { ja: p.name_ja, en: p.name_en },
    pricePerPersonYen: p.price_per_person_yen,
    persons: p.persons,
    taxRateBp: p.tax_rate_bp,
    startedAt: p.started_at,
    lastOrderAt: p.last_order_at,
    endsAt: p.ends_at,
    phase: planPhase({ lastOrderAt: p.last_order_at, endsAt: p.ends_at }, now),
    version: p.version,
    itemIds: items.map((i) => i.menu_item_id),
  };
}

/** Plans of many sessions at once (floor overview). */
export async function sessionPlansFor(
  tx: Tx,
  sessionIds: readonly string[],
  now: Date,
): Promise<
  Map<
    string,
    { name: { ja: string; en: string | null }; endsAt: Date; lastOrderAt: Date; phase: PlanPhase }
  >
> {
  if (sessionIds.length === 0) return new Map();
  const rows = await tx
    .selectFrom("table_session_plans")
    .select(["table_session_id", "name_ja", "name_en", "ends_at", "last_order_at"])
    .where("table_session_id", "in", [...sessionIds])
    .where("status", "=", "active")
    .execute();
  return new Map(
    rows.map((r) => [
      r.table_session_id,
      {
        name: { ja: r.name_ja, en: r.name_en },
        endsAt: r.ends_at,
        lastOrderAt: r.last_order_at,
        phase: planPhase({ lastOrderAt: r.last_order_at, endsAt: r.ends_at }, now),
      },
    ]),
  );
}

async function emitPlanChanged(
  tx: Tx,
  ctx: StaffContext,
  session: { id: string; tableId: string },
  orderId: string,
  orderItemId: string,
  change: "edited" | "voided" | null,
): Promise<void> {
  await appendOutbox(tx, ctx.tenantId, ctx.locationId, {
    type: "table.session.updated",
    payload: { tableSessionId: session.id, tableId: session.tableId, status: "plan" },
  });
  if (change) {
    await appendOutbox(tx, ctx.tenantId, ctx.locationId, {
      type: "order.updated",
      payload: { orderId, tableSessionId: session.id, orderItemId, change },
    });
  }
}

/**
 * Starts a plan on an open session. Snapshots the plan (name, price, tax rate) and adds the charge line
 * (price per person x persons). A previous plan whose time is over is marked finished first; a plan still running
 * must be cancelled or left to end before another one starts.
 */
export async function startSessionPlan(
  tx: Tx,
  ctx: StaffContext,
  tableSessionId: string,
  input: { planId: string; persons: number },
  now: Date,
): Promise<SessionPlanView> {
  const session = await lockSession(tx, ctx.locationId, tableSessionId);
  assertAcceptsOrders(session.status);
  const plan = await tx
    .selectFrom("menu_plans as p")
    .innerJoin("tax_rates as tr", "tr.id", "p.tax_rate_id")
    .select([
      "p.id",
      "p.name_ja",
      "p.name_en",
      "p.price_per_person_yen",
      "p.duration_minutes",
      "p.last_order_minutes",
      "p.is_active",
      "tr.rate_bp",
    ])
    .where("p.id", "=", input.planId)
    .where("p.location_id", "=", ctx.locationId)
    .executeTakeFirst();
  if (!plan) throw Errors.notFound("plan");
  if (!plan.is_active) throw Errors.unprocessable("plan_inactive", "This plan is not offered now");

  const current = await getSessionPlan(tx, tableSessionId, now);
  if (current && current.phase !== "ended")
    throw Errors.conflict("plan_already_running", "A plan is already running on this table");
  if (current)
    await tx
      .updateTable("table_session_plans")
      .set({ status: "finished" })
      .where("id", "=", current.id)
      .execute();

  const endsAt = new Date(now.getTime() + plan.duration_minutes * 60_000);
  const lastOrderAt = new Date(endsAt.getTime() - plan.last_order_minutes * 60_000);
  const sp = await tx
    .insertInto("table_session_plans")
    .values({
      tenant_id: ctx.tenantId,
      location_id: ctx.locationId,
      table_session_id: tableSessionId,
      plan_id: plan.id,
      name_ja: plan.name_ja,
      name_en: plan.name_en,
      price_per_person_yen: plan.price_per_person_yen,
      persons: input.persons,
      tax_rate_bp: plan.rate_bp,
      started_at: now,
      last_order_at: lastOrderAt,
      ends_at: endsAt,
      started_by: ctx.userId,
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  // The charge is an ordinary bill line (no kitchen ticket), so bills, receipts and reports include it as-is.
  const orderNo = await nextCounter(tx, ctx.tenantId, ctx.locationId, "order");
  const order = await tx
    .insertInto("orders")
    .values({
      tenant_id: ctx.tenantId,
      location_id: ctx.locationId,
      table_session_id: tableSessionId,
      order_no: orderNo,
      source: "STAFF_POS",
      created_by_user_id: ctx.userId,
      guest_session_id: null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const line = await tx
    .insertInto("order_items")
    .values({
      tenant_id: ctx.tenantId,
      location_id: ctx.locationId,
      order_id: order.id,
      table_session_id: tableSessionId,
      menu_item_id: null,
      line_kind: "plan",
      session_plan_id: sp.id,
      name_ja: plan.name_ja,
      name_en: plan.name_en,
      unit_price_yen: plan.price_per_person_yen,
      base_price_yen: plan.price_per_person_yen,
      options: sql`'[]'::jsonb`,
      quantity: input.persons,
      tax_rate_bp: plan.rate_bp,
      note: null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  await appendOutbox(tx, ctx.tenantId, ctx.locationId, {
    type: "order.created",
    payload: {
      orderId: order.id,
      orderNo,
      tableSessionId,
      tableName: session.tableName,
      source: "STAFF_POS",
      itemCount: 1,
    },
  });
  await emitPlanChanged(tx, ctx, session, order.id, line.id, null);
  await recordAudit(tx, ctx, {
    action: "table_session.plan_started",
    targetType: "table_session",
    targetId: tableSessionId,
    metadata: {
      planId: plan.id,
      persons: input.persons,
      pricePerPersonYen: plan.price_per_person_yen,
    },
  });
  const view = await getSessionPlan(tx, tableSessionId, now);
  if (!view) throw new Error("plan vanished");
  return view;
}

async function lockActivePlan(tx: Tx, locationId: string, tableSessionId: string, version: number) {
  const p = await tx
    .selectFrom("table_session_plans")
    .select(["id", "version", "persons", "ends_at", "last_order_at"])
    .where("table_session_id", "=", tableSessionId)
    .where("location_id", "=", locationId)
    .where("status", "=", "active")
    .forUpdate()
    .executeTakeFirst();
  if (!p) throw Errors.notFound("plan");
  if (p.version !== version)
    throw Errors.conflict("version_conflict", "The plan was changed by someone else");
  const line = await tx
    .selectFrom("order_items")
    .select(["id", "order_id", "status"])
    .where("session_plan_id", "=", p.id)
    .where("line_kind", "=", "plan")
    .executeTakeFirstOrThrow();
  return { plan: p, line };
}

/** Changes the number of persons (the charge line follows) and/or extends the time limit. */
export async function updateSessionPlan(
  tx: Tx,
  ctx: StaffContext,
  tableSessionId: string,
  change: { version: number; persons?: number | undefined; extendMinutes?: number | undefined },
  now: Date,
): Promise<SessionPlanView> {
  const session = await lockSession(tx, ctx.locationId, tableSessionId);
  if (session.status === "closed")
    throw Errors.conflict("session_closed", "This table session is closed");
  const { plan, line } = await lockActivePlan(tx, ctx.locationId, tableSessionId, change.version);
  const persons = change.persons ?? plan.persons;
  const extend = (change.extendMinutes ?? 0) * 60_000;
  await tx
    .updateTable("table_session_plans")
    .set((eb) => ({
      persons,
      ends_at: new Date(plan.ends_at.getTime() + extend),
      last_order_at: new Date(plan.last_order_at.getTime() + extend),
      version: eb("version", "+", 1),
    }))
    .where("id", "=", plan.id)
    .execute();
  if (persons !== plan.persons && line.status === "active")
    await tx
      .updateTable("order_items")
      .set((eb) => ({ quantity: persons, version: eb("version", "+", 1) }))
      .where("id", "=", line.id)
      .execute();
  await emitPlanChanged(
    tx,
    ctx,
    session,
    line.order_id,
    line.id,
    persons !== plan.persons ? "edited" : null,
  );
  await recordAudit(tx, ctx, {
    action: "table_session.plan_updated",
    targetType: "table_session",
    targetId: tableSessionId,
    metadata: {
      from: { persons: plan.persons },
      to: { persons },
      extendMinutes: change.extendMinutes ?? 0,
    },
  });
  const view = await getSessionPlan(tx, tableSessionId, now);
  if (!view) throw new Error("plan vanished");
  return view;
}

/** Cancels the plan: its charge line is voided (reason required) and guests return to the normal menu. */
export async function cancelSessionPlan(
  tx: Tx,
  ctx: StaffContext,
  tableSessionId: string,
  input: { version: number; reason: string },
): Promise<void> {
  const session = await lockSession(tx, ctx.locationId, tableSessionId);
  if (session.status === "closed")
    throw Errors.conflict("session_closed", "This table session is closed");
  // Voiding the charge changes the day's figures: not allowed once the business day is closed.
  await assertBusinessDayOpen(tx, ctx);
  const { plan, line } = await lockActivePlan(tx, ctx.locationId, tableSessionId, input.version);
  await tx
    .updateTable("table_session_plans")
    .set((eb) => ({
      status: "cancelled",
      cancelled_at: new Date(),
      cancelled_by: ctx.userId,
      version: eb("version", "+", 1),
    }))
    .where("id", "=", plan.id)
    .execute();
  if (line.status === "active")
    await tx
      .updateTable("order_items")
      .set((eb) => ({
        status: "voided",
        voided_at: new Date(),
        voided_by: ctx.userId,
        void_reason: Array.from(input.reason).slice(0, 200).join(""),
        version: eb("version", "+", 1),
      }))
      .where("id", "=", line.id)
      .execute();
  await emitPlanChanged(tx, ctx, session, line.order_id, line.id, "voided");
  await recordAudit(tx, ctx, {
    action: "table_session.plan_cancelled",
    targetType: "table_session",
    targetId: tableSessionId,
    metadata: { reason: input.reason },
  });
}
