/**
 * printing: a branch's receipt printers (chosen by model in Settings → Printers) and their job queue.
 *
 * Cloud models (Epson Server Direct Print, Star CloudPRNT) poll this server with a secret token in their URL; the app
 * renders each receipt into a 1-bit raster and queues it here, so printing works from any device or browser. Models
 * without cloud printing (the device prints through a maker's app or its print dialog) never get a token or jobs.
 */
import { inflateSync } from "node:zlib";
import {
  PRINTER_MODELS,
  isCloudConnection,
  type PrinterDto,
  type PrinterModel,
  type PrintJobDto,
} from "@restaurant-platform/contracts";
import type { Db, Tx } from "../../infrastructure/database/db.js";
import { newQrToken } from "../../infrastructure/security/tokens.js";
import { Errors } from "../../shared/errors/app-error.js";
import type { StaffContext } from "../../shared/types/access-context.js";
import { recordAudit } from "../audit/index.js";
import {
  DRAWER_CONFIRM_WINDOW_MS,
  DRAWER_JOB_EXPIRY_MS,
  createReceiptPrint,
  resolveTerminal,
  syncFromJobs,
} from "./hardware.js";

/** A printer counts as online when it polled within this window (they poll every few seconds). */
const ONLINE_WINDOW_MS = 60_000;
/** Jobs not collected by then fail instead of printing unexpectedly late. */
const JOB_EXPIRY_MS = 10 * 60_000;
/** A job handed to the printer but never confirmed is offered again after this. */
const RESEND_AFTER_MS = 60_000;
const MAX_RASTER_BYTES = 2_560_000;

export interface PrinterInput {
  name: string;
  model: string;
  paperMm: number;
  isDefault?: boolean | undefined;
}

export function printerModel(code: string): PrinterModel | undefined {
  return PRINTER_MODELS.find((m) => m.code === code);
}

/** Printer dots across the printable width (203 dpi = 8 dots/mm): 58 mm → 384, 80 mm → 576. */
export function printableDots(paperMm: number): number {
  const mm = paperMm === 58 ? 48 : paperMm === 80 ? 72 : Math.max(24, paperMm - 8);
  return Math.min(1024, mm * 8);
}

function assertModelAndPaper(model: string, paperMm: number): PrinterModel {
  const m = printerModel(model);
  if (!m) throw Errors.unprocessable("unknown_printer_model", "Unknown printer model");
  if (m.paperMm.length > 0 ? !m.paperMm.includes(paperMm) : paperMm < 30 || paperMm > 120)
    throw Errors.unprocessable(
      "unsupported_paper_width",
      "This model does not take that paper width",
    );
  return m;
}

type PrinterRow = {
  id: string;
  name: string;
  model: string;
  paper_mm: number;
  is_default: boolean;
  last_seen_at: Date | null;
  version: number;
  token: string | null;
};

function toDto(r: PrinterRow, revealToken: boolean, now: Date): PrinterDto {
  const cloud = isCloudConnection(printerModel(r.model)?.connection);
  return {
    id: r.id,
    name: r.name,
    model: r.model,
    paperMm: r.paper_mm,
    isDefault: r.is_default,
    lastSeenAt: r.last_seen_at?.toISOString() ?? null,
    online:
      cloud &&
      r.last_seen_at !== null &&
      now.getTime() - r.last_seen_at.getTime() < ONLINE_WINDOW_MS,
    version: r.version,
    deviceToken: cloud && revealToken ? r.token : null,
  };
}

export async function listPrinters(
  tx: Tx,
  locationId: string,
  opts: { revealTokens: boolean; now?: Date },
): Promise<PrinterDto[]> {
  const rows = await tx
    .selectFrom("printers as p")
    .leftJoin("printer_tokens as t", (j) =>
      j.onRef("t.printer_id", "=", "p.id").on("t.revoked_at", "is", null),
    )
    .select([
      "p.id",
      "p.name",
      "p.model",
      "p.paper_mm",
      "p.is_default",
      "p.last_seen_at",
      "p.version",
      "t.token",
    ])
    .where("p.location_id", "=", locationId)
    .orderBy("p.is_default", "desc")
    .orderBy("p.created_at")
    .execute();
  const now = opts.now ?? new Date();
  return rows.map((r) => toDto(r, opts.revealTokens, now));
}

async function clearDefault(tx: Tx, locationId: string): Promise<void> {
  await tx
    .updateTable("printers")
    .set({ is_default: false })
    .where("location_id", "=", locationId)
    .where("is_default", "=", true)
    .execute();
}

async function issueToken(tx: Tx, ctx: StaffContext, printerId: string): Promise<void> {
  await tx
    .insertInto("printer_tokens")
    .values({
      token: newQrToken(),
      tenant_id: ctx.tenantId,
      location_id: ctx.locationId,
      printer_id: printerId,
    })
    .execute();
}

async function revokeTokens(tx: Tx, printerId: string): Promise<void> {
  await tx
    .updateTable("printer_tokens")
    .set({ revoked_at: new Date() })
    .where("printer_id", "=", printerId)
    .where("revoked_at", "is", null)
    .execute();
}

export async function createPrinter(
  tx: Tx,
  ctx: StaffContext,
  input: PrinterInput,
): Promise<string> {
  const model = assertModelAndPaper(input.model, input.paperMm);
  const existing = await tx
    .selectFrom("printers")
    .select("id")
    .where("location_id", "=", ctx.locationId)
    .limit(1)
    .executeTakeFirst();
  // The branch's first printer is its default.
  const isDefault = input.isDefault === true || !existing;
  if (isDefault) await clearDefault(tx, ctx.locationId);
  const row = await tx
    .insertInto("printers")
    .values({
      tenant_id: ctx.tenantId,
      location_id: ctx.locationId,
      name: input.name.trim(),
      model: model.code,
      paper_mm: input.paperMm,
      is_default: isDefault,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  if (isCloudConnection(model.connection)) await issueToken(tx, ctx, row.id);
  await recordAudit(tx, ctx, {
    action: "printer.created",
    targetType: "printer",
    targetId: row.id,
    metadata: { model: model.code, paperMm: input.paperMm },
  });
  return row.id;
}

export async function updatePrinter(
  tx: Tx,
  ctx: StaffContext,
  printerId: string,
  input: PrinterInput & { version: number; newToken?: boolean | undefined },
): Promise<void> {
  const current = await tx
    .selectFrom("printers")
    .select(["id", "model", "version"])
    .where("id", "=", printerId)
    .where("location_id", "=", ctx.locationId)
    .forUpdate()
    .executeTakeFirst();
  if (!current) throw Errors.notFound("printer");
  if (current.version !== input.version)
    throw Errors.conflict("version_conflict", "The printer was changed by someone else");
  const model = assertModelAndPaper(input.model, input.paperMm);
  if (input.isDefault === true) await clearDefault(tx, ctx.locationId);
  await tx
    .updateTable("printers")
    .set((eb) => ({
      name: input.name.trim(),
      model: model.code,
      paper_mm: input.paperMm,
      ...(input.isDefault === undefined ? {} : { is_default: input.isDefault }),
      version: eb("version", "+", 1),
      updated_at: new Date(),
    }))
    .where("id", "=", printerId)
    .execute();
  const wasCloud = isCloudConnection(printerModel(current.model)?.connection);
  const isCloud = isCloudConnection(model.connection);
  if (!isCloud && wasCloud) await revokeTokens(tx, printerId);
  if (isCloud && (!wasCloud || input.newToken === true)) {
    await revokeTokens(tx, printerId);
    await issueToken(tx, ctx, printerId);
  }
  await recordAudit(tx, ctx, {
    action: "printer.updated",
    targetType: "printer",
    targetId: printerId,
    metadata: { model: model.code, paperMm: input.paperMm, newToken: input.newToken === true },
  });
}

export async function deletePrinter(tx: Tx, ctx: StaffContext, printerId: string): Promise<void> {
  const res = await tx
    .deleteFrom("printers")
    .where("id", "=", printerId)
    .where("location_id", "=", ctx.locationId)
    .executeTakeFirst();
  if (res.numDeletedRows === 0n) throw Errors.notFound("printer");
  await recordAudit(tx, ctx, {
    action: "printer.deleted",
    targetType: "printer",
    targetId: printerId,
  });
}

export async function createPrintJob(
  tx: Tx,
  ctx: StaffContext,
  printerId: string,
  input: {
    kind: "receipt" | "test";
    receiptId?: string | null | undefined;
    receiptPrintId?: string | null | undefined;
    terminalKey?: string | undefined;
    widthDots: number;
    heightDots: number;
    rasterDeflateBase64: string;
  },
): Promise<PrintJobDto> {
  const printer = await tx
    .selectFrom("printers")
    .select(["id", "model", "paper_mm"])
    .where("id", "=", printerId)
    .where("location_id", "=", ctx.locationId)
    .executeTakeFirst();
  if (!printer) throw Errors.notFound("printer");
  if (!isCloudConnection(printerModel(printer.model)?.connection))
    throw Errors.unprocessable(
      "printer_not_cloud",
      "This printer prints from the device, not through the cloud",
    );
  if (input.widthDots % 8 !== 0 || input.widthDots > printableDots(printer.paper_mm))
    throw Errors.validation({ widthDots: "wider than the printer's paper" });
  let raster: Buffer;
  try {
    raster = inflateSync(Buffer.from(input.rasterDeflateBase64, "base64"), {
      maxOutputLength: MAX_RASTER_BYTES,
    });
  } catch {
    throw Errors.validation({ rasterDeflateBase64: "not a valid compressed raster" });
  }
  if (raster.length !== (input.widthDots / 8) * input.heightDots)
    throw Errors.validation({ rasterDeflateBase64: "size does not match width × height" });
  let receiptPrintId: string | null = null;
  if (input.kind === "receipt" && !input.receiptId)
    throw Errors.validation({ receiptId: "required for a receipt" });
  if (input.receiptId) {
    if (input.kind !== "receipt") throw Errors.validation({ receiptId: "only for a receipt" });
    const receipt = await tx
      .selectFrom("receipts")
      .select("id")
      .where("id", "=", input.receiptId)
      .where("location_id", "=", ctx.locationId)
      .executeTakeFirst();
    if (!receipt) throw Errors.notFound("receipt");
    if (input.receiptPrintId) {
      // The print record decided original/reprint before the image (with its mark) was drawn.
      const rp = await tx
        .selectFrom("receipt_prints")
        .select(["id", "receipt_id", "channel", "printer_id", "state"])
        .where("id", "=", input.receiptPrintId)
        .where("location_id", "=", ctx.locationId)
        .executeTakeFirst();
      if (
        !rp ||
        rp.receipt_id !== input.receiptId ||
        rp.channel !== "cloud" ||
        rp.printer_id !== printerId ||
        rp.state !== "queued"
      )
        throw Errors.conflict("receipt_print_mismatch", "That receipt print cannot take this job");
      const taken = await tx
        .selectFrom("print_jobs")
        .select("id")
        .where("receipt_print_id", "=", rp.id)
        .executeTakeFirst();
      if (taken)
        throw Errors.conflict("receipt_print_mismatch", "That receipt print already has its job");
      receiptPrintId = rp.id;
    } else {
      // Older clients: record the print here (the image has no reprint mark: they never asked).
      const terminal = await resolveTerminal(tx, ctx, input.terminalKey);
      receiptPrintId = (
        await createReceiptPrint(
          tx,
          ctx,
          input.receiptId,
          { channel: "cloud", printerId },
          terminal,
        )
      ).id;
    }
  }
  const job = await tx
    .insertInto("print_jobs")
    .values({
      tenant_id: ctx.tenantId,
      location_id: ctx.locationId,
      printer_id: printerId,
      kind: input.kind,
      receipt_id: input.receiptId ?? null,
      receipt_print_id: receiptPrintId,
      drawer_pin: null,
      width_dots: input.widthDots,
      height_dots: input.heightDots,
      raster,
      created_by: ctx.userId,
    })
    .returning(["id", "status", "error"])
    .executeTakeFirstOrThrow();
  return { id: job.id, status: job.status, error: job.error };
}

export async function getPrintJob(tx: Tx, locationId: string, jobId: string): Promise<PrintJobDto> {
  await expireLocationJobs(tx, locationId);
  const job = await tx
    .selectFrom("print_jobs")
    .select(["id", "status", "error"])
    .where("id", "=", jobId)
    .where("location_id", "=", locationId)
    .executeTakeFirst();
  if (!job) throw Errors.notFound("print job");
  return job;
}

// ---------------------------------------------------------------- printer side (polling)

export interface PrinterRef {
  tenantId: string;
  locationId: string;
  printerId: string;
}

/** Public resolution of a printer's URL token (no tenant context yet). */
export async function resolvePrinterToken(db: Db, token: string): Promise<PrinterRef | null> {
  if (!/^[A-Za-z0-9_-]{22,64}$/.test(token)) return null;
  const row = await db
    .selectFrom("printer_tokens")
    .select(["tenant_id", "location_id", "printer_id"])
    .where("token", "=", token)
    .where("revoked_at", "is", null)
    .executeTakeFirst();
  return row
    ? { tenantId: row.tenant_id, locationId: row.location_id, printerId: row.printer_id }
    : null;
}

/** Records that the printer called in (and its status text, if any). */
export async function touchPrinter(
  tx: Tx,
  printerId: string,
  status: string | null,
): Promise<void> {
  await tx
    .updateTable("printers")
    .set({ last_seen_at: new Date(), ...(status ? { last_status: status.slice(0, 200) } : {}) })
    .where("id", "=", printerId)
    .execute();
}

export type QueuedJob =
  | { id: string; kind: "image"; widthDots: number; heightDots: number; raster: Buffer }
  /** A cash drawer command only (nothing printed). */
  | { id: string; kind: "drawer"; pin: "pin2" | "pin5" };

/**
 * Jobs that can no longer be delivered as intended. Never collected: failed (a drawer after 90 s, so it can never pop
 * open long after the sale; a receipt after 10 minutes). Collected but never confirmed: unknown (a drawer after its
 * confirmation window; a receipt at its expiry: it may have printed).
 */
async function expireJobs(tx: Tx, scope: { printerId?: string; locationId?: string }, now: Date) {
  const t = now.getTime();
  const base = () => {
    let q = tx.updateTable("print_jobs");
    if (scope.printerId) q = q.where("printer_id", "=", scope.printerId);
    if (scope.locationId) q = q.where("location_id", "=", scope.locationId);
    return q;
  };
  await base()
    .set({ status: "failed", error: "not_collected", finished_at: now })
    .where("status", "=", "queued")
    .where((eb) =>
      eb.or([
        eb.and([
          eb("kind", "=", "drawer"),
          eb("created_at", "<", new Date(t - DRAWER_JOB_EXPIRY_MS)),
        ]),
        eb.and([eb("kind", "<>", "drawer"), eb("created_at", "<", new Date(t - JOB_EXPIRY_MS))]),
      ]),
    )
    .execute();
  await base()
    .set({ status: "unknown", error: "no_confirmation", finished_at: now })
    .where("status", "=", "sent")
    .where((eb) =>
      eb.or([
        eb.and([
          eb("kind", "=", "drawer"),
          eb("sent_at", "<", new Date(t - DRAWER_CONFIRM_WINDOW_MS)),
        ]),
        eb.and([eb("kind", "<>", "drawer"), eb("created_at", "<", new Date(t - JOB_EXPIRY_MS))]),
      ]),
    )
    .execute();
}

async function expireLocationJobs(tx: Tx, locationId: string): Promise<void> {
  await expireJobs(tx, { locationId }, new Date());
  await syncFromJobs(tx, locationId);
}

/**
 * The next job for this printer, marked sent: the oldest queued one, or one sent earlier but never confirmed.
 * `peek` only tells whether one is waiting (Star asks first, then fetches).
 */
export async function nextJob(
  tx: Tx,
  printerId: string,
  opts: { peek?: boolean; jobId?: string | null; now?: Date } = {},
): Promise<QueuedJob | null> {
  const now = opts.now ?? new Date();
  await expireJobs(tx, { printerId }, now);
  let q = tx
    .selectFrom("print_jobs")
    .select(["id", "kind", "location_id", "drawer_pin", "width_dots", "height_dots", "raster"])
    .where("printer_id", "=", printerId)
    .where((eb) =>
      eb.or([
        eb("status", "=", "queued"),
        // A receipt handed over but never confirmed is offered again; a DRAWER command never is (it may have
        // opened already: a second pulse would open it again).
        eb.and([
          eb("status", "=", "sent"),
          eb("kind", "<>", "drawer"),
          eb("sent_at", "<", new Date(now.getTime() - RESEND_AFTER_MS)),
        ]),
        // The printer is fetching the job it was just told about (Star: same token).
        // (Never a drawer command: if its first download was lost, staff recover by hand instead.)
        ...(opts.jobId
          ? [
              eb.and([
                eb("status", "=", "sent"),
                eb("kind", "<>", "drawer"),
                eb("id", "=", opts.jobId),
              ]),
            ]
          : []),
      ]),
    )
    .orderBy("created_at")
    .limit(1);
  if (opts.jobId) q = q.where("id", "=", opts.jobId);
  const job = await q.forUpdate().skipLocked().executeTakeFirst();
  if (!job) return null;
  if (!opts.peek) {
    await tx
      .updateTable("print_jobs")
      .set({ status: "sent", sent_at: now })
      .where("id", "=", job.id)
      .execute();
    await syncFromJobs(tx, job.location_id, printerId);
  }
  if (job.kind === "drawer") return { id: job.id, kind: "drawer", pin: job.drawer_pin ?? "pin2" };
  if (job.raster === null || job.width_dots === null || job.height_dots === null) return null;
  return {
    id: job.id,
    kind: "image",
    widthDots: job.width_dots,
    heightDots: job.height_dots,
    raster: job.raster,
  };
}

/** The printer's result for a job it was sent. Unknown ids are ignored (a late or duplicate report). */
export async function finishJob(
  tx: Tx,
  printerId: string,
  jobId: string | null,
  ok: boolean,
  error: string | null,
): Promise<void> {
  let q = tx
    .updateTable("print_jobs")
    .set({
      status: ok ? "printed" : "failed",
      error: ok ? null : (error ?? "printer_error").slice(0, 200),
      finished_at: new Date(),
    })
    .where("printer_id", "=", printerId);
  if (jobId) {
    if (!/^[0-9a-f-]{36}$/i.test(jobId)) return;
    // A named job's result is recorded even after it became `unknown` (a late report: the truth, and it never
    // causes anything to be sent again).
    q = q.where("id", "=", jobId).where("status", "in", ["sent", "unknown"]);
  } else {
    // No id from the printer: the oldest job in flight is the one it just finished.
    const oldest = await tx
      .selectFrom("print_jobs")
      .select("id")
      .where("printer_id", "=", printerId)
      .where("status", "=", "sent")
      .orderBy("sent_at")
      .limit(1)
      .executeTakeFirst();
    if (!oldest) return;
    q = q.where("id", "=", oldest.id).where("status", "=", "sent");
  }
  const done = await q.returning("location_id").executeTakeFirst();
  if (done) await syncFromJobs(tx, done.location_id, printerId);
}
