import { Router } from "express";
import { z } from "zod";
import { type AppDeps, serverNow } from "../../../app/deps.js";
import { withTenantTransaction } from "../../../infrastructure/database/db.js";
import {
  parseIdempotencyKey,
  withIdempotency,
} from "../../../infrastructure/database/idempotency.js";
import { Errors } from "../../../shared/errors/app-error.js";
import { appendOutbox } from "../../../infrastructure/events/outbox.js";
import { parse } from "../../../shared/http/validate.js";
import { requirePermission } from "../../authorization/index.js";
import { requireFeature } from "../../entitlements/index.js";
import { staff } from "../../identity/http/middleware.js";
import { recordAudit } from "../../audit/index.js";
import {
  MAX_NOTE_LENGTH,
  OrderItemsBody,
  cancelSessionPlan,
  editOrderItem,
  getBill,
  getSessionPlan,
  placeOrder,
  startSessionPlan,
  updateSessionPlan,
  voidOrderItem,
} from "../index.js";

const Id = z.uuid();

export function orderRoutes(deps: AppDeps): Router {
  const r = Router();

  // ---------------------------------------------------------------- plans on a table (食べ放題 / 飲み放題)

  r.get("/sessions/:id/plan", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "tables.view");
    const id = parse(Id, req.params["id"]);
    const plan = await withTenantTransaction(deps.db, ctx, async (tx) => {
      await requireFeature(tx, ctx.locationId, "dine_in_pos");
      return getSessionPlan(tx, id, serverNow(deps));
    });
    res.json({ plan, serverTime: serverNow(deps).toISOString() });
  });

  r.post("/sessions/:id/plan", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "orders.create");
    const id = parse(Id, req.params["id"]);
    const body = parse(
      z.strictObject({ planId: z.uuid(), persons: z.int().min(1).max(99) }),
      req.body,
    );
    const plan = await withTenantTransaction(deps.db, ctx, async (tx) => {
      await requireFeature(tx, ctx.locationId, "dine_in_pos");
      return startSessionPlan(tx, ctx, id, body, serverNow(deps));
    });
    res.status(201).json({ plan });
  });

  r.patch("/sessions/:id/plan", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "orders.edit");
    const id = parse(Id, req.params["id"]);
    const body = parse(
      z.strictObject({
        version: z.int().min(1),
        persons: z.int().min(1).max(99).optional(),
        extendMinutes: z.int().min(1).max(600).optional(),
      }),
      req.body,
    );
    const plan = await withTenantTransaction(deps.db, ctx, async (tx) => {
      await requireFeature(tx, ctx.locationId, "dine_in_pos");
      return updateSessionPlan(tx, ctx, id, body, serverNow(deps));
    });
    res.json({ plan });
  });

  r.delete("/sessions/:id/plan", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "orders.edit");
    const id = parse(Id, req.params["id"]);
    const body = parse(
      z.strictObject({ version: z.int().min(1), reason: z.string().trim().min(1).max(200) }),
      req.body,
    );
    await withTenantTransaction(deps.db, ctx, async (tx) => {
      await requireFeature(tx, ctx.locationId, "dine_in_pos");
      await cancelSessionPlan(tx, ctx, id, body);
    });
    res.status(204).end();
  });

  // ---------------------------------------------------------------- call staff (呼び出し)

  r.post("/sessions/:id/staff-call/ack", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "tables.view");
    const id = parse(Id, req.params["id"]);
    await withTenantTransaction(deps.db, ctx, async (tx) => {
      const row = await tx
        .updateTable("table_sessions")
        .set({ staff_called_at: null })
        .where("id", "=", id)
        .where("location_id", "=", ctx.locationId)
        .returning(["table_id", "status"])
        .executeTakeFirst();
      if (!row) throw Errors.notFound("table session");
      await appendOutbox(tx, ctx.tenantId, ctx.locationId, {
        type: "table.session.updated",
        payload: { tableSessionId: id, tableId: row.table_id, status: row.status },
      });
      await recordAudit(tx, ctx, {
        action: "table_session.staff_call_acknowledged",
        targetType: "table_session",
        targetId: id,
      });
    });
    res.status(204).end();
  });

  r.post("/sessions/:id/orders", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "orders.create");
    const id = parse(Id, req.params["id"]);
    const key = parseIdempotencyKey(req.header("idempotency-key"));
    const body = parse(OrderItemsBody, req.body);
    const result = await withTenantTransaction(deps.db, ctx, async (tx) => {
      await requireFeature(tx, ctx.locationId, "dine_in_pos");
      return withIdempotency(
        tx,
        { tenantId: ctx.tenantId, scope: `staff-order:${id}`, key, request: body.items },
        async () => ({
          status: 201,
          body: await placeOrder(tx, ctx, id, body.items, serverNow(deps)),
        }),
      );
    });
    if (result.replayed) res.setHeader("Idempotent-Replayed", "true");
    res.status(result.status).json(result.body);
  });

  r.patch("/order-items/:id", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "orders.edit");
    const id = parse(Id, req.params["id"]);
    const body = parse(
      z
        .strictObject({
          version: z.int().min(1),
          quantity: z.int().min(1).max(99).optional(),
          note: z.string().max(MAX_NOTE_LENGTH).nullish(),
        })
        .refine(
          (b) => b.quantity !== undefined || b.note !== undefined,
          "quantity or note required",
        ),
      req.body,
    );
    await withTenantTransaction(deps.db, ctx, async (tx) => {
      await requireFeature(tx, ctx.locationId, "dine_in_pos");
      await editOrderItem(tx, ctx, id, body);
    });
    res.status(204).end();
  });

  r.post("/order-items/:id/void", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "orders.edit");
    const id = parse(Id, req.params["id"]);
    const { reason } = parse(
      z.strictObject({ reason: z.string().trim().min(1).max(200).nullish() }),
      req.body,
    );
    await withTenantTransaction(deps.db, ctx, async (tx) => {
      await requireFeature(tx, ctx.locationId, "dine_in_pos");
      await voidOrderItem(tx, ctx, id, reason ?? null);
    });
    res.status(204).end();
  });

  r.get("/sessions/:id/bill", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "tables.view");
    const id = parse(Id, req.params["id"]);
    res.json(
      await withTenantTransaction(deps.db, ctx, async (tx) => {
        await requireFeature(tx, ctx.locationId, "dine_in_pos");
        const exists = await tx
          .selectFrom("table_sessions")
          .select("id")
          .where("id", "=", id)
          .where("location_id", "=", ctx.locationId)
          .executeTakeFirst();
        if (!exists) throw Errors.notFound("table session");
        return getBill(tx, ctx.locationId, id);
      }),
    );
  });

  return r;
}
