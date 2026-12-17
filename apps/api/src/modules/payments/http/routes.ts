import { Router } from "express";
import { z } from "zod";
import type { AppDeps } from "../../../app/deps.js";
import { withTenantTransaction } from "../../../infrastructure/database/db.js";
import {
  parseIdempotencyKey,
  withIdempotency,
} from "../../../infrastructure/database/idempotency.js";
import { parse } from "../../../shared/http/validate.js";
import { requirePermission } from "../../authorization/index.js";
import { requireFeature } from "../../entitlements/index.js";
import { staff } from "../../identity/http/middleware.js";
import { hardwareAfterPayment, listReceiptPrints } from "../../printing/hardware.js";
import { MAX_CASH_RECEIVED_YEN, checkoutCash, closeEmptySession, getReceipt } from "../index.js";

const Id = z.uuid();
const CashBody = z.strictObject({
  amountReceivedYen: z.int().min(0).max(MAX_CASH_RECEIVED_YEN),
  expectedTotalYen: z.int().min(1).max(MAX_CASH_RECEIVED_YEN),
});

export function paymentRoutes(deps: AppDeps): Router {
  const r = Router();

  r.post("/sessions/:id/checkout/cash", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "checkout.perform");
    const id = parse(Id, req.params["id"]);
    const key = parseIdempotencyKey(req.header("idempotency-key"));
    const body = parse(CashBody, req.body);
    const result = await withTenantTransaction(deps.db, ctx, async (tx) => {
      await requireFeature(tx, ctx.locationId, "cash_checkout");
      return withIdempotency(
        tx,
        { tenantId: ctx.tenantId, scope: `checkout:${id}`, key, request: body },
        async () => ({
          status: 201,
          body: await checkoutCash(tx, ctx, id, body),
        }),
      );
    });
    if (result.replayed) res.setHeader("Idempotent-Replayed", "true");
    // The payment is committed. The terminal's drawer is requested in its own transaction: whatever happens to the
    // hardware, the payment stands, and a retry or replay finds the same single drawer operation.
    const hardware = await hardwareAfterPayment(
      deps.db,
      ctx,
      req.header("x-terminal-key"),
      result.body.paymentId,
      (err) => {
        deps.logger.warn({ err }, "cash drawer request after checkout failed");
      },
    );
    res.status(result.status).json(hardware ? { ...result.body, hardware } : result.body);
  });

  // Not entitlement-gated (wind-down): closing a session with nothing billable only frees the table and revokes
  // guest devices, which a suspended restaurant must still be able to do.
  r.post("/sessions/:id/close", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "sessions.manage");
    const id = parse(Id, req.params["id"]);
    await withTenantTransaction(deps.db, ctx, (tx) => closeEmptySession(tx, ctx, id));
    res.status(204).end();
  });

  // Not entitlement-gated: issued receipts are the restaurant's records and stay readable during a suspension.
  r.get("/receipts/:id", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "receipts.view");
    const id = parse(Id, req.params["id"]);
    res.json(
      await withTenantTransaction(deps.db, ctx, async (tx) => ({
        ...(await getReceipt(tx, ctx.locationId, id)),
        prints: await listReceiptPrints(tx, ctx.locationId, id),
      })),
    );
  });

  return r;
}
