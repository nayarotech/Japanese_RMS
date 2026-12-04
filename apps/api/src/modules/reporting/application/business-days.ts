/**
 * Sales & business-day close (Phase 3B.1, audit B-07). Always the branch of the CURRENT session: no request carries a
 * branch id. Permissions are checked here (service boundary), not only in routes:
 *   sales.view          owner, manager, cashier   daily report (preliminary for an open day)
 *   business_day.close  owner, manager            confirm/correct the opening float, close the day
 *   business_day.reopen owner                     reopen a closed day (password re-entry + reason)
 *
 * Integrity:
 * - Every mutation locks the day's `business_days` row FOR UPDATE; writes that change a day's figures hold it FOR SHARE
 *   (business-day-guard.ts), so a close always sees every payment of its day and no payment can enter a closed day.
 * - The close recomputes every figure on the server. The client sends only what a person counted plus the expected
 *   cash it reviewed; if that differs from the server's figure the close is refused (409 report_changed), never
 *   silently adjusted. Duplicate submissions replay through the Idempotency-Key, and a second close of a closed day
 *   is refused (409 business_day_closed).
 * - Closes, reopens and cash entries are append-only (UPDATE/DELETE revoked from the runtime role): closing again after
 *   a reopen adds a new record; earlier ones are kept.
 * - The clock is the database transaction time, the same one that stamps payments.
 */
import type {
  BusinessDayCloseDto,
  DailySalesReportDto,
  DailySalesViewDto,
} from "@restaurant-platform/contracts";
import { sql } from "kysely";
import { z } from "zod";
import type { AppDeps } from "../../../app/deps.js";
import { type Tx, withTenantTransaction } from "../../../infrastructure/database/db.js";
import { withIdempotency } from "../../../infrastructure/database/idempotency.js";
import { AppError, Errors } from "../../../shared/errors/app-error.js";
import type { StaffContext } from "../../../shared/types/access-context.js";
import { recordAudit } from "../../audit/index.js";
import { requirePermission } from "../../authorization/index.js";
import { verifyPassword } from "../../identity/application/passwords.js";
import { branchClock, ensureBusinessDay } from "../business-day-guard.js";
import {
  type BusinessDayRules,
  businessDateOf,
  parseBusinessDate,
} from "../domain/business-day.js";
import { buildDailyReport, cashEntriesOf, effectiveOpeningFloat } from "./daily-report.js";

const MAX_YEN = 10_000_000;
const reason = z.string().trim().min(1).max(500);

export const BusinessDateParam = z
  .string()
  .refine((s) => parseBusinessDate(s) !== null, "YYYY-MM-DD");

export const OpeningFloatInput = z.strictObject({
  amountYen: z.int().min(0).max(MAX_YEN),
  /** The entry this one replaces (null = first confirmation). A stale or duplicate request is refused. */
  replacesId: z.uuid().nullable(),
  /** Required for a correction. */
  reason: reason.nullish(),
});

export const CloseInput = z.strictObject({
  countedCashYen: z.int().min(0).max(1_000_000_000),
  /** The expected cash shown when the count was entered: must equal the server's figure. */
  expectedCashYen: z.int().min(0).max(1_000_000_000),
  discrepancyReason: reason.nullish(),
});

export const ReopenInput = z.strictObject({
  /** The close being reopened (the latest one): protects against reopening twice or a stale screen. */
  closeNo: z.int().min(1),
  reason,
  password: z.string().min(1).max(200),
});

// ---------------------------------------------------------------- shared

interface DayContext {
  rules: BusinessDayRules;
  now: Date;
  today: string;
}

async function dayContext(tx: Tx, locationId: string): Promise<DayContext> {
  const { rules, now } = await branchClock(tx, locationId);
  return { rules, now, today: businessDateOf(now, rules) };
}

function assertNotFuture(date: string, today: string) {
  if (date > today)
    throw Errors.unprocessable("business_date_in_future", "This business day has not started yet", {
      today,
    });
}

/** Creates (if needed) and locks the day's row for a mutation. */
async function lockDay(tx: Tx, ctx: StaffContext, date: string) {
  await ensureBusinessDay(tx, ctx, date);
  return tx
    .selectFrom("business_days")
    .select(["id", "status", "close_count", "version"])
    .where("location_id", "=", ctx.locationId)
    .where("business_date", "=", date)
    .forUpdate()
    .executeTakeFirstOrThrow();
}

const dayClosed = (date: string) =>
  Errors.conflict("business_day_closed", "This business day is already closed", {
    businessDate: date,
  });

function audit(tx: Tx, ctx: StaffContext, action: string, dayId: string, meta: object) {
  return recordAudit(tx, ctx, {
    action,
    targetType: "business_day",
    targetId: dayId,
    metadata: { ...meta, sessionId: ctx.sessionId },
  });
}

async function closesOf(tx: Tx, businessDayId: string): Promise<BusinessDayCloseDto[]> {
  const rows = await tx
    .selectFrom("business_day_closes as c")
    .innerJoin("users as u", "u.id", "c.closed_by")
    .leftJoin("business_day_reopens as r", "r.close_id", "c.id")
    .leftJoin("users as ru", "ru.id", "r.reopened_by")
    .select([
      "c.id",
      "c.close_no",
      "c.closed_at",
      "u.display_name as closed_by",
      "c.opening_float_yen",
      "c.expected_cash_yen",
      "c.counted_cash_yen",
      "c.discrepancy_yen",
      "c.discrepancy_reason",
      "c.gross_sales_yen",
      "r.reopened_at",
      "r.reason as reopen_reason",
      "ru.display_name as reopened_by",
    ])
    .where("c.business_day_id", "=", businessDayId)
    .orderBy("c.close_no")
    .execute();
  return rows.map((r) => ({
    id: r.id,
    closeNo: r.close_no,
    closedAt: r.closed_at.toISOString(),
    closedBy: r.closed_by,
    openingFloatYen: r.opening_float_yen,
    expectedCashYen: Number(r.expected_cash_yen),
    countedCashYen: Number(r.counted_cash_yen),
    discrepancyYen: Number(r.discrepancy_yen),
    discrepancyReason: r.discrepancy_reason,
    grossSalesYen: Number(r.gross_sales_yen),
    reopened:
      r.reopened_at && r.reopen_reason
        ? { at: r.reopened_at.toISOString(), by: r.reopened_by ?? "", reason: r.reopen_reason }
        : null,
  }));
}

// ---------------------------------------------------------------- read

export async function getDailySales(
  deps: AppDeps,
  ctx: StaffContext,
  requestedDate: string | undefined,
): Promise<DailySalesViewDto> {
  requirePermission(ctx, "sales.view");
  return withTenantTransaction(deps.db, { tenantId: ctx.tenantId }, async (tx) => {
    const day = await dayContext(tx, ctx.locationId);
    const date = requestedDate ?? day.today;
    assertNotFuture(date, day.today);
    const [row, location, recent] = await Promise.all([
      tx
        .selectFrom("business_days")
        .select(["id", "status"])
        .where("location_id", "=", ctx.locationId)
        .where("business_date", "=", date)
        .executeTakeFirst(),
      tx
        .selectFrom("locations")
        .select("default_opening_float_yen")
        .where("id", "=", ctx.locationId)
        .executeTakeFirstOrThrow(),
      tx
        .selectFrom("business_days")
        .select([
          sql<string>`to_char(business_date, 'YYYY-MM-DD')`.as("date"),
          "status",
          "close_count",
        ])
        .where("location_id", "=", ctx.locationId)
        .orderBy("business_date", "desc")
        .limit(31)
        .execute(),
    ]);
    const closes = row ? await closesOf(tx, row.id) : [];
    const cashEntries = await cashEntriesOf(tx, row?.id ?? null);
    const status = row?.status ?? "open";
    let report: DailySalesReportDto;
    if (row?.status === "closed") {
      // A closed day shows exactly what was closed (immutable snapshot of the latest close).
      const latest = await tx
        .selectFrom("business_day_closes")
        .select("report")
        .where("business_day_id", "=", row.id)
        .orderBy("close_no", "desc")
        .limit(1)
        .executeTakeFirstOrThrow();
      report = latest.report as unknown as DailySalesReportDto;
    } else {
      report = await buildDailyReport(tx, {
        locationId: ctx.locationId,
        businessDate: date,
        rules: day.rules,
        businessDayId: row?.id ?? null,
        now: day.now,
      });
    }
    return {
      businessDate: date,
      today: day.today,
      status,
      report,
      defaultOpeningFloatYen: location.default_opening_float_yen,
      cashEntries,
      closes,
      recentDays: recent.map((d) => ({
        businessDate: d.date,
        status: d.status,
        closeCount: d.close_count,
      })),
      permissions: {
        canClose: ctx.permissions.has("business_day.close"),
        canReopen: ctx.permissions.has("business_day.reopen"),
      },
    };
  });
}

// ---------------------------------------------------------------- opening cash

export async function setOpeningFloat(
  deps: AppDeps,
  ctx: StaffContext,
  date: string,
  input: z.infer<typeof OpeningFloatInput>,
): Promise<{ id: string; amountYen: number }> {
  requirePermission(ctx, "business_day.close");
  return withTenantTransaction(deps.db, { tenantId: ctx.tenantId }, async (tx) => {
    const day = await dayContext(tx, ctx.locationId);
    assertNotFuture(date, day.today);
    const row = await lockDay(tx, ctx, date);
    if (row.status === "closed") throw dayClosed(date);
    const current = effectiveOpeningFloat(await cashEntriesOf(tx, row.id));
    if ((current?.id ?? null) !== input.replacesId)
      throw Errors.conflict(
        "opening_float_changed",
        "The opening cash was changed by someone else",
        { current: current ? { id: current.id, amountYen: current.amountYen } : null },
      );
    const correction = current !== null;
    const why = input.reason?.trim() || null;
    if (correction && !why)
      throw Errors.validation({ reason: "A reason is required to correct the opening cash" });
    const inserted = await tx
      .insertInto("cash_movements")
      .values({
        tenant_id: ctx.tenantId,
        location_id: ctx.locationId,
        business_day_id: row.id,
        kind: "opening_float",
        amount_yen: input.amountYen,
        supersedes_id: current?.id ?? null,
        reason: why,
        recorded_by: ctx.userId,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await audit(
      tx,
      ctx,
      correction ? "business_day.opening_float_corrected" : "business_day.opening_float_confirmed",
      row.id,
      {
        businessDate: date,
        amountYen: input.amountYen,
        ...(correction ? { previousYen: current.amountYen, reason: why } : {}),
      },
    );
    return { id: inserted.id, amountYen: input.amountYen };
  });
}

// ---------------------------------------------------------------- close

export async function closeBusinessDay(
  deps: AppDeps,
  ctx: StaffContext,
  date: string,
  input: z.infer<typeof CloseInput>,
  idempotencyKey: string,
) {
  requirePermission(ctx, "business_day.close");
  return withTenantTransaction(deps.db, { tenantId: ctx.tenantId }, (tx) =>
    withIdempotency(
      tx,
      {
        tenantId: ctx.tenantId,
        scope: `business-day-close:${ctx.locationId}:${date}`,
        key: idempotencyKey,
        request: input,
      },
      async () => {
        const day = await dayContext(tx, ctx.locationId);
        assertNotFuture(date, day.today);
        const row = await lockDay(tx, ctx, date);
        if (row.status === "closed") throw dayClosed(date);
        // Figures are read AFTER the lock: every payment of this day has committed or will be refused.
        const report = await buildDailyReport(tx, {
          locationId: ctx.locationId,
          businessDate: date,
          rules: day.rules,
          businessDayId: row.id,
          now: day.now,
        });
        if (report.cash.openingFloatYen === null)
          throw Errors.conflict(
            "opening_float_required",
            "Confirm the opening cash before closing the day",
          );
        if (report.outstanding.count > 0)
          throw Errors.conflict(
            "unresolved_transactions",
            "Settle or close every open table and online order of this day first",
            {
              tables: report.outstanding.tables,
              onlineOrders: report.outstanding.onlineOrders,
            },
          );
        if (report.integrityIssues > 0)
          throw Errors.conflict(
            "report_inconsistent",
            "Some payments do not match their recorded totals. Contact support before closing.",
            { issues: report.integrityIssues },
          );
        if (report.cash.expectedYen !== input.expectedCashYen)
          throw Errors.conflict("report_changed", "The figures changed. Review them again.", {
            expectedCashYen: report.cash.expectedYen,
          });
        const discrepancy = input.countedCashYen - report.cash.expectedYen;
        const why = input.discrepancyReason?.trim() || null;
        if (discrepancy !== 0 && !why)
          throw Errors.validation({
            discrepancyReason: "A reason is required when counted cash differs from expected",
          });
        const closeNo = row.close_count + 1;
        const close = await tx
          .insertInto("business_day_closes")
          .values({
            tenant_id: ctx.tenantId,
            location_id: ctx.locationId,
            business_day_id: row.id,
            business_date: date,
            close_no: closeNo,
            window_start: report.window.start,
            window_end: report.window.end,
            gross_sales_yen: report.sales.grossYen,
            tax_total_yen: report.sales.taxYen,
            transaction_count: report.sales.transactionCount,
            opening_float_yen: report.cash.openingFloatYen,
            cash_sales_yen: report.cash.cashSalesYen,
            expected_cash_yen: report.cash.expectedYen,
            counted_cash_yen: input.countedCashYen,
            discrepancy_yen: discrepancy,
            discrepancy_reason: discrepancy === 0 ? null : why,
            report: sql<Record<string, unknown>>`${JSON.stringify(report)}::jsonb`,
            closed_by: ctx.userId,
          })
          .returning(["id", "closed_at"])
          .executeTakeFirstOrThrow();
        await tx
          .updateTable("business_days")
          .set({
            status: "closed",
            close_count: closeNo,
            version: row.version + 1,
            updated_at: day.now,
          })
          .where("id", "=", row.id)
          .execute();
        await audit(tx, ctx, "business_day.closed", row.id, {
          businessDate: date,
          closeNo,
          closeId: close.id,
          grossSalesYen: report.sales.grossYen,
          transactionCount: report.sales.transactionCount,
          openingFloatYen: report.cash.openingFloatYen,
          expectedCashYen: report.cash.expectedYen,
          countedCashYen: input.countedCashYen,
          discrepancyYen: discrepancy,
          discrepancyReason: discrepancy === 0 ? null : why,
        });
        return {
          status: 201,
          body: {
            businessDate: date,
            closeId: close.id,
            closeNo,
            closedAt: close.closed_at.toISOString(),
            expectedCashYen: report.cash.expectedYen,
            countedCashYen: input.countedCashYen,
            discrepancyYen: discrepancy,
          },
        };
      },
    ),
  );
}

// ---------------------------------------------------------------- reopen (owner, re-authenticated)

export async function reopenBusinessDay(
  deps: AppDeps,
  ctx: StaffContext,
  date: string,
  input: z.infer<typeof ReopenInput>,
): Promise<{ businessDate: string; reopenedCloseNo: number }> {
  requirePermission(ctx, "business_day.reopen");
  // Re-authentication: the signed-in owner types their password again. Limited per person; argon2 runs before any
  // lock is taken. A failed attempt is audited on its own (the reopen itself is not attempted).
  await deps.limits.reauthPerUser(ctx.userId);
  const user = await deps.db
    .selectFrom("users")
    .select(["password_hash", "status"])
    .where("id", "=", ctx.userId)
    .executeTakeFirst();
  const ok =
    user !== undefined &&
    user.status === "active" &&
    (await verifyPassword(user.password_hash, input.password));
  if (!ok) {
    await withTenantTransaction(deps.db, { tenantId: ctx.tenantId }, (tx) =>
      recordAudit(tx, ctx, {
        action: "business_day.reopen_denied",
        targetType: "business_day",
        metadata: { businessDate: date, reason: "reauth_failed", sessionId: ctx.sessionId },
      }),
    );
    throw new AppError(403, "reauth_failed", "The password is not correct");
  }
  return withTenantTransaction(deps.db, { tenantId: ctx.tenantId }, async (tx) => {
    const day = await dayContext(tx, ctx.locationId);
    assertNotFuture(date, day.today);
    const row = await lockDay(tx, ctx, date);
    if (row.status !== "closed")
      throw Errors.conflict("business_day_not_closed", "This business day is not closed");
    if (row.close_count !== input.closeNo)
      throw Errors.conflict(
        "close_changed",
        "This business day was closed again since you looked",
        {
          closeNo: row.close_count,
        },
      );
    const close = await tx
      .selectFrom("business_day_closes")
      .select("id")
      .where("business_day_id", "=", row.id)
      .where("close_no", "=", input.closeNo)
      .executeTakeFirstOrThrow();
    await tx
      .insertInto("business_day_reopens")
      .values({
        tenant_id: ctx.tenantId,
        location_id: ctx.locationId,
        business_day_id: row.id,
        close_id: close.id,
        reason: input.reason.trim(),
        reopened_by: ctx.userId,
      })
      .execute();
    await tx
      .updateTable("business_days")
      .set({ status: "open", version: row.version + 1, updated_at: day.now })
      .where("id", "=", row.id)
      .execute();
    await audit(tx, ctx, "business_day.reopened", row.id, {
      businessDate: date,
      closeNo: input.closeNo,
      closeId: close.id,
      reason: input.reason.trim(),
    });
    return { businessDate: date, reopenedCloseNo: input.closeNo };
  });
}
