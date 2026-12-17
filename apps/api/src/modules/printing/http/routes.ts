import express, { Router } from "express";
import { z } from "zod";
import type { AppDeps } from "../../../app/deps.js";
import { withTenantTransaction } from "../../../infrastructure/database/db.js";
import { parse } from "../../../shared/http/validate.js";
import { can, requirePermission } from "../../authorization/index.js";
import { staff } from "../../identity/http/middleware.js";
import {
  createPrintJob,
  createPrinter,
  deletePrinter,
  finishJob,
  getPrintJob,
  listPrinters,
  nextJob,
  resolvePrinterToken,
  touchPrinter,
  updatePrinter,
} from "../index.js";
import { epsonPrintRequest, parseEpsonResponse, starJobHeaders, starPng } from "../protocols.js";

const Id = z.uuid();
const PrinterBody = z.strictObject({
  name: z.string().trim().min(1).max(40),
  model: z.string().regex(/^[a-z0-9_]{1,40}$/),
  paperMm: z.int().min(30).max(120),
  isDefault: z.boolean().optional(),
});
const JobBody = z.strictObject({
  kind: z.enum(["receipt", "test"]),
  receiptId: z.uuid().nullish(),
  receiptPrintId: z.uuid().nullish(),
  widthDots: z.int().min(8).max(1024),
  heightDots: z.int().min(1).max(20_000),
  rasterDeflateBase64: z.string().min(1).max(1_000_000),
});

/** Staff: manage the branch's printers (owners) and queue receipts on them (anyone who can see receipts). */
export function printingRoutes(deps: AppDeps): Router {
  const r = Router();

  r.get("/printers", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "receipts.view");
    const printers = await withTenantTransaction(deps.db, ctx, (tx) =>
      listPrinters(tx, ctx.locationId, { revealTokens: can(ctx, "settings.manage") }),
    );
    res.json({ printers });
  });

  r.post("/printers", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "settings.manage");
    const body = parse(PrinterBody, req.body);
    const id = await withTenantTransaction(deps.db, ctx, (tx) => createPrinter(tx, ctx, body));
    res.status(201).json({ id });
  });

  r.put("/printers/:id", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "settings.manage");
    const id = parse(Id, req.params["id"]);
    const body = parse(
      PrinterBody.extend({ version: z.int().min(1), newToken: z.boolean().optional() }),
      req.body,
    );
    await withTenantTransaction(deps.db, ctx, (tx) => updatePrinter(tx, ctx, id, body));
    res.status(204).end();
  });

  r.delete("/printers/:id", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "settings.manage");
    const id = parse(Id, req.params["id"]);
    await withTenantTransaction(deps.db, ctx, (tx) => deletePrinter(tx, ctx, id));
    res.status(204).end();
  });

  r.post("/printers/:id/jobs", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "receipts.view");
    const id = parse(Id, req.params["id"]);
    const body = parse(JobBody, req.body);
    const terminalKey = req.header("x-terminal-key");
    const job = await withTenantTransaction(deps.db, ctx, (tx) =>
      createPrintJob(tx, ctx, id, { ...body, terminalKey }),
    );
    res.status(201).json(job);
  });

  r.get("/print-jobs/:id", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "receipts.view");
    const id = parse(Id, req.params["id"]);
    res.json(
      await withTenantTransaction(deps.db, ctx, (tx) => getPrintJob(tx, ctx.locationId, id)),
    );
  });

  return r;
}

/**
 * Public endpoints the printers themselves poll (configured once in the printer's own setup page). The secret token
 * in the path identifies the printer; nothing else is accepted from it but its own jobs' results.
 */
export function cloudPrintRoutes(deps: AppDeps): Router {
  const r = Router();
  const form = express.urlencoded({ extended: false, limit: "256kb" });

  async function printerFor(token: string, ip: string | undefined) {
    await deps.limits.printerPollPerToken(token.slice(0, 64));
    await deps.limits.publicReadPerIp(ip ?? "unknown");
    return resolvePrinterToken(deps.db, token);
  }
  const tokenOf = (raw: unknown) => (typeof raw === "string" ? raw : "");

  // ---- Epson Server Direct Print: POST form { ConnectionType: GetRequest | SetResponse, ID, Name, ResponseFile }
  r.post("/cloudprint/epson/:token", form, async (req, res) => {
    const ref = await printerFor(tokenOf(req.params["token"]), req.ip);
    if (!ref) {
      res.status(404).end();
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const type = typeof body["ConnectionType"] === "string" ? body["ConnectionType"] : "";
    const xml = await withTenantTransaction(deps.db, { tenantId: ref.tenantId }, async (tx) => {
      await touchPrinter(tx, ref.printerId, null);
      if (type === "SetResponse") {
        const file = typeof body["ResponseFile"] === "string" ? body["ResponseFile"] : "";
        for (const result of parseEpsonResponse(file))
          await finishJob(tx, ref.printerId, result.jobId, result.ok, result.code);
        return null;
      }
      const job = await nextJob(tx, ref.printerId);
      return job ? epsonPrintRequest(job) : null;
    });
    res.setHeader("Cache-Control", "no-store");
    if (!xml) {
      res.status(200).end();
      return;
    }
    res.status(200).type("text/xml; charset=utf-8").send(xml);
  });

  // ---- Star CloudPRNT: POST poll (JSON status) -> { jobReady }, GET the job, DELETE to confirm.
  r.post("/cloudprint/star/:token", async (req, res) => {
    const ref = await printerFor(tokenOf(req.params["token"]), req.ip);
    if (!ref) {
      res.status(404).end();
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const status =
      typeof body["statusCode"] === "string" ? decodeURIComponent(body["statusCode"]) : null;
    const job = await withTenantTransaction(deps.db, { tenantId: ref.tenantId }, async (tx) => {
      await touchPrinter(tx, ref.printerId, status);
      return nextJob(tx, ref.printerId, { peek: true });
    });
    res.setHeader("Cache-Control", "no-store");
    res.json(
      job ? { jobReady: true, mediaTypes: ["image/png"], jobToken: job.id } : { jobReady: false },
    );
  });

  r.get("/cloudprint/star/:token", async (req, res) => {
    const ref = await printerFor(tokenOf(req.params["token"]), req.ip);
    if (!ref) {
      res.status(404).end();
      return;
    }
    const jobId = typeof req.query["token"] === "string" ? req.query["token"] : null;
    const job = await withTenantTransaction(deps.db, { tenantId: ref.tenantId }, async (tx) => {
      await touchPrinter(tx, ref.printerId, null);
      return nextJob(tx, ref.printerId, {
        jobId: jobId && Id.safeParse(jobId).success ? jobId : null,
      });
    });
    res.setHeader("Cache-Control", "no-store");
    if (!job) {
      res.status(404).end();
      return;
    }
    for (const [k, v] of Object.entries(starJobHeaders(job))) res.setHeader(k, v);
    res
      .status(200)
      .type("image/png")
      .send(await starPng(job));
  });

  r.delete("/cloudprint/star/:token", async (req, res) => {
    const ref = await printerFor(tokenOf(req.params["token"]), req.ip);
    if (!ref) {
      res.status(404).end();
      return;
    }
    const code = typeof req.query["code"] === "string" ? req.query["code"] : "";
    const jobId = typeof req.query["token"] === "string" ? req.query["token"] : null;
    await withTenantTransaction(deps.db, { tenantId: ref.tenantId }, async (tx) => {
      await touchPrinter(tx, ref.printerId, null);
      await finishJob(tx, ref.printerId, jobId, code.startsWith("2"), code || null);
    });
    res.status(200).end();
  });

  return r;
}
