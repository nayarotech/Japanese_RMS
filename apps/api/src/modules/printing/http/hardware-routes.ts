/**
 * POS hardware (staff session required, CSRF on mutations):
 * - terminals: owners register this device as a register, move it to a new device, set its printer and drawer;
 * - this terminal (`X-Terminal-Key`): its settings and diagnostics, manual drawer opening (permission + rate limit +
 *   audit), and the claim / report steps a device runs when IT sends the command (maker app, serial port);
 * - receipt prints: every print and reprint of an issued receipt, and the receipt history.
 * No route accepts printer commands or bytes: the server derives every command from the saved model and settings.
 */
import { Router } from "express";
import { z } from "zod";
import type { AppDeps } from "../../../app/deps.js";
import { withTenantTransaction } from "../../../infrastructure/database/db.js";
import { Errors } from "../../../shared/errors/app-error.js";
import { parse } from "../../../shared/http/validate.js";
import { requirePermission } from "../../authorization/index.js";
import { staff } from "../../identity/http/middleware.js";
import {
  claimDrawerOperation,
  createReceiptPrint,
  createTerminal,
  currentTerminal,
  getDrawerOperation,
  listReceiptHistory,
  listTerminals,
  pairTerminal,
  reportDrawerOperation,
  reportReceiptPrint,
  requestDrawerOpen,
  requireTerminal,
  resolveTerminal,
  revokeTerminal,
  updateTerminal,
} from "../hardware.js";

const Id = z.uuid();
const Name = z.string().trim().min(1).max(40);
const TerminalBody = z.strictObject({
  name: Name,
  receiptPrinterId: z.uuid().nullable(),
  autoPrint: z.boolean(),
  autoDrawer: z.boolean(),
  drawerConnection: z.enum(["none", "printer"]),
  drawerPin: z.enum(["pin2", "pin5"]),
  refundDrawer: z.boolean(),
  version: z.int().min(1),
});
const OpenBody = z.strictObject({
  reason: z.enum(["manual", "refund", "test", "recovery"]),
  note: z.string().trim().max(200).nullish(),
  recoveryOf: z.uuid().nullish(),
});
const ReportBody = z.strictObject({
  state: z.enum(["sent", "confirmed", "failed", "unknown"]),
  error: z.string().max(200).nullish(),
});
const PrintBody = z.strictObject({
  channel: z.enum(["cloud", "device_app", "serial", "dialog"]),
  printerId: z.uuid().nullish(),
  auto: z.boolean().optional(),
});
const HistoryQuery = z.object({
  before: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export function hardwareRoutes(deps: AppDeps): Router {
  const r = Router();
  const key = (req: { header: (n: string) => string | undefined }) => req.header("x-terminal-key");

  // ---------------------------------------------------------------- terminals (owners manage, managers view)
  r.get("/terminals", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "settings.view");
    res.json({
      terminals: await withTenantTransaction(deps.db, ctx, (tx) =>
        listTerminals(tx, ctx.locationId),
      ),
    });
  });

  r.post("/terminals", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "settings.manage");
    const body = parse(z.strictObject({ name: Name }), req.body);
    res
      .status(201)
      .json(await withTenantTransaction(deps.db, ctx, (tx) => createTerminal(tx, ctx, body)));
  });

  r.post("/terminals/:id/pair", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "settings.manage");
    const id = parse(Id, req.params["id"]);
    res.json(await withTenantTransaction(deps.db, ctx, (tx) => pairTerminal(tx, ctx, id)));
  });

  r.put("/terminals/:id", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "settings.manage");
    const id = parse(Id, req.params["id"]);
    const body = parse(TerminalBody, req.body);
    await withTenantTransaction(deps.db, ctx, (tx) => updateTerminal(tx, ctx, id, body));
    res.status(204).end();
  });

  r.delete("/terminals/:id", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "settings.manage");
    const id = parse(Id, req.params["id"]);
    await withTenantTransaction(deps.db, ctx, (tx) => revokeTerminal(tx, ctx, id));
    res.status(204).end();
  });

  // ---------------------------------------------------------------- this terminal
  r.get("/terminals/current", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "receipts.view");
    res.json(
      await withTenantTransaction(deps.db, ctx, async (tx) =>
        currentTerminal(tx, ctx, await requireTerminal(tx, ctx, key(req))),
      ),
    );
  });

  r.post("/terminals/current/drawer/open", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "cash_drawer.open");
    const body = parse(OpenBody, req.body);
    if ((body.reason === "recovery") !== Boolean(body.recoveryOf))
      throw Errors.validation({ recoveryOf: "required with (and only with) reason recovery" });
    const result = await withTenantTransaction(deps.db, ctx, async (tx) => {
      const t = await requireTerminal(tx, ctx, key(req));
      await deps.limits.drawerOpenPerTerminal(t.id);
      return requestDrawerOpen(tx, ctx, t, {
        reason: body.reason,
        note: body.note ?? null,
        recoveryOf: body.recoveryOf ?? null,
      });
    });
    res.status(201).json(result.operation);
  });

  r.get("/drawer-operations/:id", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "receipts.view");
    const id = parse(Id, req.params["id"]);
    res.json(
      await withTenantTransaction(deps.db, ctx, (tx) => getDrawerOperation(tx, ctx.locationId, id)),
    );
  });

  // The terminal that will send the command itself (maker app / serial port) takes the operation first. A sale's
  // operation needs only the checkout permission (it was created by the payment); anything else was already
  // authorized when it was requested.
  r.post("/drawer-operations/:id/claim", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "checkout.perform");
    const id = parse(Id, req.params["id"]);
    res.json(
      await withTenantTransaction(deps.db, ctx, async (tx) =>
        claimDrawerOperation(tx, ctx, await requireTerminal(tx, ctx, key(req)), id),
      ),
    );
  });

  r.post("/drawer-operations/:id/report", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "checkout.perform");
    const id = parse(Id, req.params["id"]);
    const body = parse(ReportBody, req.body);
    res.json(
      await withTenantTransaction(deps.db, ctx, async (tx) =>
        reportDrawerOperation(tx, ctx, await requireTerminal(tx, ctx, key(req)), id, {
          state: body.state,
          error: body.error ?? null,
        }),
      ),
    );
  });

  // ---------------------------------------------------------------- receipt prints and history
  r.get("/receipts", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "receipts.view");
    const q = parse(HistoryQuery, req.query);
    res.json(
      await withTenantTransaction(deps.db, ctx, (tx) =>
        listReceiptHistory(tx, ctx.locationId, { beforeNo: q.before, limit: q.limit }),
      ),
    );
  });

  r.post("/receipts/:id/prints", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "receipts.view");
    const id = parse(Id, req.params["id"]);
    const body = parse(PrintBody, req.body);
    const print = await withTenantTransaction(deps.db, ctx, async (tx) =>
      createReceiptPrint(
        tx,
        ctx,
        id,
        { channel: body.channel, printerId: body.printerId ?? null, auto: body.auto === true },
        await resolveTerminal(tx, ctx, key(req)),
      ),
    );
    res.status(201).json(print);
  });

  r.post("/receipt-prints/:id/report", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "receipts.view");
    const id = parse(Id, req.params["id"]);
    const body = parse(ReportBody, req.body);
    res.json(
      await withTenantTransaction(deps.db, ctx, async (tx) =>
        reportReceiptPrint(
          tx,
          ctx,
          id,
          { state: body.state, error: body.error ?? null },
          await resolveTerminal(tx, ctx, key(req)),
        ),
      ),
    );
  });

  return r;
}
