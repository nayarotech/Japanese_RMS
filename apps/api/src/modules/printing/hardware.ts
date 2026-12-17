/**
 * POS hardware: terminals (registered registers), cash drawer operations and receipt print records.
 *
 * Trust model:
 * - A terminal is a device an owner registered for one branch. It proves itself with `X-Terminal-Key: <id>.<secret>`
 *   (secret kept on the device, SHA-256 stored here) ON TOP of a staff session with the right permission. Drawer
 *   operations exist only for a terminal, so nobody can open a register's drawer from another device or branch.
 * - Drawer commands are never built from client input: the server picks the command from the printer model and the
 *   terminal's saved pin. Clients can only ask for an operation with a fixed reason.
 * - A sale opens the drawer at most once per payment (DB unique index), and nothing ever retries a drawer command
 *   whose outcome is unknown: staff use an authorized manual opening (reason `recovery`) instead.
 */
import { timingSafeEqual } from "node:crypto";
import {
  type CurrentTerminalResponse,
  type DrawerOperationDto,
  type DrawerReason,
  type HardwareChannel,
  type HardwareOpState,
  type HardwareReportDto,
  type PaymentHardwareDto,
  type PosTerminalDto,
  type PosTerminalSettingsDto,
  type ReceiptHistoryItemDto,
  type ReceiptPrintDto,
  type ReceiptPrintInputDto,
  channelOf,
  printerCapabilities,
} from "@restaurant-platform/contracts";
import { sql } from "kysely";
import type { Db, Tx } from "../../infrastructure/database/db.js";
import { withTenantTransaction } from "../../infrastructure/database/db.js";
import { newQrToken, sha256 } from "../../infrastructure/security/tokens.js";
import { AppError, Errors } from "../../shared/errors/app-error.js";
import type { StaffContext } from "../../shared/types/access-context.js";
import { recordAudit } from "../audit/index.js";
import { can } from "../authorization/index.js";
import { type PaymentForDrawer, saleDrawerDecision } from "./drawer-policy.js";
import { listPrinters, printerModel } from "./index.js";

/** A drawer command not collected by the printer in this time fails: a drawer must never pop open minutes later. */
export const DRAWER_JOB_EXPIRY_MS = 90_000;
/** A drawer command collected but not confirmed within this time is `unknown` (and never sent again). */
export const DRAWER_CONFIRM_WINDOW_MS = 60_000;
/** A device must execute a claimed drawer operation within this time; older ones can no longer be claimed. */
export const DEVICE_CLAIM_WINDOW_MS = 120_000;
/**
 * A sale opens the drawer only this soon after its payment. A late replay of the payment request (idempotency, a
 * reload that resends it, a request from another register) never creates a NEW drawer opening for an old sale.
 */
export const SALE_DRAWER_WINDOW_MS = 120_000;
/**
 * A second print of the same receipt within this time while the first is still in flight is refused (a double tap
 * or a double click), so one tap never becomes two numbered reprints.
 */
export const REPRINT_DEBOUNCE_MS = 3_000;
/** last_seen_at is refreshed at most this often (it is diagnostics, not a hot path). */
const SEEN_REFRESH_MS = 60_000;

const KEY_RE = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{22,64})$/i;

export const terminalNotRecognized = () =>
  new AppError(
    403,
    "terminal_not_recognized",
    "This device is not a registered POS terminal of this branch",
  );

// ---------------------------------------------------------------- terminals

type TerminalRow = {
  id: string;
  name: string;
  receipt_printer_id: string | null;
  auto_print: boolean;
  auto_drawer: boolean;
  drawer_connection: "none" | "printer";
  drawer_pin: "pin2" | "pin5";
  refund_drawer: boolean;
  version: number;
  last_seen_at: Date | null;
  created_at: Date;
};

const TERMINAL_COLUMNS = [
  "id",
  "name",
  "receipt_printer_id",
  "auto_print",
  "auto_drawer",
  "drawer_connection",
  "drawer_pin",
  "refund_drawer",
  "version",
  "last_seen_at",
  "created_at",
] as const;

function terminalDto(r: TerminalRow): PosTerminalDto {
  return {
    id: r.id,
    name: r.name,
    receiptPrinterId: r.receipt_printer_id,
    autoPrint: r.auto_print,
    autoDrawer: r.auto_drawer,
    drawerConnection: r.drawer_connection,
    drawerPin: r.drawer_pin,
    refundDrawer: r.refund_drawer,
    version: r.version,
    lastSeenAt: r.last_seen_at?.toISOString() ?? null,
    createdAt: r.created_at.toISOString(),
  };
}

export async function listTerminals(tx: Tx, locationId: string): Promise<PosTerminalDto[]> {
  const rows = await tx
    .selectFrom("pos_terminals")
    .select(TERMINAL_COLUMNS)
    .where("location_id", "=", locationId)
    .where("revoked_at", "is", null)
    .orderBy("created_at")
    .execute();
  return rows.map(terminalDto);
}

/** Resolves `X-Terminal-Key` to a live terminal of the session's branch, or null. */
export async function resolveTerminal(
  tx: Tx,
  ctx: StaffContext,
  header: string | undefined,
): Promise<TerminalRow | null> {
  const m = header ? KEY_RE.exec(header) : null;
  if (!m?.[1] || !m[2]) return null;
  const row = await tx
    .selectFrom("pos_terminals")
    .select([...TERMINAL_COLUMNS, "secret_hash"])
    .where("id", "=", m[1].toLowerCase())
    .where("location_id", "=", ctx.locationId)
    .where("revoked_at", "is", null)
    .executeTakeFirst();
  if (!row) return null;
  const presented = sha256(m[2]);
  if (presented.length !== row.secret_hash.length || !timingSafeEqual(presented, row.secret_hash))
    return null;
  if (!row.last_seen_at || Date.now() - row.last_seen_at.getTime() > SEEN_REFRESH_MS)
    await tx
      .updateTable("pos_terminals")
      .set({ last_seen_at: new Date() })
      .where("id", "=", row.id)
      .execute();
  return {
    id: row.id,
    name: row.name,
    receipt_printer_id: row.receipt_printer_id,
    auto_print: row.auto_print,
    auto_drawer: row.auto_drawer,
    drawer_connection: row.drawer_connection,
    drawer_pin: row.drawer_pin,
    refund_drawer: row.refund_drawer,
    version: row.version,
    last_seen_at: row.last_seen_at,
    created_at: row.created_at,
  };
}

export async function requireTerminal(
  tx: Tx,
  ctx: StaffContext,
  header: string | undefined,
): Promise<TerminalRow> {
  const t = await resolveTerminal(tx, ctx, header);
  if (!t) throw terminalNotRecognized();
  return t;
}

export async function createTerminal(
  tx: Tx,
  ctx: StaffContext,
  input: { name: string },
): Promise<{ id: string; secret: string }> {
  const count = await tx
    .selectFrom("pos_terminals")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("location_id", "=", ctx.locationId)
    .where("revoked_at", "is", null)
    .executeTakeFirstOrThrow();
  if (Number(count.n) >= 50)
    throw Errors.unprocessable("too_many_terminals", "A branch can have up to 50 terminals");
  const secret = newQrToken();
  const row = await tx
    .insertInto("pos_terminals")
    .values({
      tenant_id: ctx.tenantId,
      location_id: ctx.locationId,
      name: input.name.trim(),
      secret_hash: sha256(secret),
      created_by: ctx.userId,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await recordAudit(tx, ctx, {
    action: "pos_terminal.created",
    targetType: "pos_terminal",
    targetId: row.id,
    metadata: { name: input.name.trim() },
  });
  return { id: row.id, secret };
}

/** Moves a terminal to the calling device (new tablet): a new secret; the old device stops being the terminal. */
export async function pairTerminal(
  tx: Tx,
  ctx: StaffContext,
  terminalId: string,
): Promise<{ id: string; secret: string }> {
  const secret = newQrToken();
  const res = await tx
    .updateTable("pos_terminals")
    .set((eb) => ({
      secret_hash: sha256(secret),
      version: eb("version", "+", 1),
      updated_at: new Date(),
    }))
    .where("id", "=", terminalId)
    .where("location_id", "=", ctx.locationId)
    .where("revoked_at", "is", null)
    .executeTakeFirst();
  if (res.numUpdatedRows === 0n) throw Errors.notFound("terminal");
  await recordAudit(tx, ctx, {
    action: "pos_terminal.paired",
    targetType: "pos_terminal",
    targetId: terminalId,
  });
  return { id: terminalId, secret };
}

/** Validates a terminal's hardware settings against its printer's documented capabilities. */
async function assertSettings(tx: Tx, ctx: StaffContext, s: PosTerminalSettingsDto): Promise<void> {
  let model: string | null;
  if (s.receiptPrinterId) {
    const p = await tx
      .selectFrom("printers")
      .select("model")
      .where("id", "=", s.receiptPrinterId)
      .where("location_id", "=", ctx.locationId)
      .executeTakeFirst();
    if (!p) throw Errors.unprocessable("printer_not_found", "That printer is not in this branch");
    model = p.model;
  } else {
    const def = await tx
      .selectFrom("printers")
      .select("model")
      .where("location_id", "=", ctx.locationId)
      .where("is_default", "=", true)
      .executeTakeFirst();
    model = def?.model ?? null;
  }
  if (s.drawerConnection === "none") return;
  const caps = printerCapabilities(model);
  if (!caps.drawer)
    throw Errors.unprocessable(
      "drawer_unsupported",
      "This printer connection cannot open a cash drawer",
    );
  if (!caps.pins.includes(s.drawerPin))
    throw Errors.unprocessable(
      "drawer_pin_unsupported",
      "This printer connection cannot use that drawer pin",
      { pins: caps.pins },
    );
}

export async function updateTerminal(
  tx: Tx,
  ctx: StaffContext,
  terminalId: string,
  input: PosTerminalSettingsDto & { name: string; version: number },
): Promise<void> {
  const current = await tx
    .selectFrom("pos_terminals")
    .select(["version"])
    .where("id", "=", terminalId)
    .where("location_id", "=", ctx.locationId)
    .where("revoked_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  if (!current) throw Errors.notFound("terminal");
  if (current.version !== input.version)
    throw Errors.conflict("version_conflict", "The terminal was changed by someone else");
  await assertSettings(tx, ctx, input);
  await tx
    .updateTable("pos_terminals")
    .set((eb) => ({
      name: input.name.trim(),
      receipt_printer_id: input.receiptPrinterId,
      auto_print: input.autoPrint,
      auto_drawer: input.autoDrawer,
      drawer_connection: input.drawerConnection,
      drawer_pin: input.drawerPin,
      refund_drawer: input.refundDrawer,
      version: eb("version", "+", 1),
      updated_at: new Date(),
    }))
    .where("id", "=", terminalId)
    .execute();
  await recordAudit(tx, ctx, {
    action: "pos_terminal.updated",
    targetType: "pos_terminal",
    targetId: terminalId,
    metadata: {
      receiptPrinterId: input.receiptPrinterId,
      autoPrint: input.autoPrint,
      autoDrawer: input.autoDrawer,
      drawerConnection: input.drawerConnection,
      drawerPin: input.drawerPin,
      refundDrawer: input.refundDrawer,
    },
  });
}

export async function revokeTerminal(tx: Tx, ctx: StaffContext, terminalId: string): Promise<void> {
  const res = await tx
    .updateTable("pos_terminals")
    .set({ revoked_at: new Date(), updated_at: new Date() })
    .where("id", "=", terminalId)
    .where("location_id", "=", ctx.locationId)
    .where("revoked_at", "is", null)
    .executeTakeFirst();
  if (res.numUpdatedRows === 0n) throw Errors.notFound("terminal");
  await recordAudit(tx, ctx, {
    action: "pos_terminal.revoked",
    targetType: "pos_terminal",
    targetId: terminalId,
  });
}

/** The terminal's receipt printer: its own choice, else the branch default. */
async function terminalPrinter(tx: Tx, ctx: StaffContext, t: TerminalRow) {
  const printers = await listPrinters(tx, ctx.locationId, { revealTokens: false });
  return (
    (t.receipt_printer_id ? printers.find((p) => p.id === t.receipt_printer_id) : undefined) ??
    printers.find((p) => p.isDefault) ??
    null
  );
}

export async function currentTerminal(
  tx: Tx,
  ctx: StaffContext,
  t: TerminalRow,
): Promise<CurrentTerminalResponse> {
  await expireStaleDrawerOperations(tx, ctx.locationId);
  const rows = await drawerQuery(tx, ctx.locationId)
    .where("d.terminal_id", "=", t.id)
    .orderBy("d.created_at", "desc")
    .limit(10)
    .execute();
  return {
    terminal: terminalDto(t),
    printer: await terminalPrinter(tx, ctx, t),
    recentDrawerOperations: rows.map(drawerDto),
    permissions: {
      canOpenDrawer: can(ctx, "cash_drawer.open"),
      canManage: can(ctx, "settings.manage"),
    },
  };
}

// ---------------------------------------------------------------- drawer operations

function drawerQuery(tx: Tx, locationId: string) {
  return tx
    .selectFrom("drawer_operations as d")
    .select([
      "d.id",
      "d.terminal_id",
      "d.printer_id",
      "d.reason",
      "d.payment_id",
      "d.channel",
      "d.state",
      "d.pin",
      "d.error",
      "d.created_at",
      "d.requested_by",
    ])
    .where("d.location_id", "=", locationId);
}

type DrawerRow = Awaited<ReturnType<ReturnType<typeof drawerQuery>["executeTakeFirstOrThrow"]>>;

function drawerDto(r: DrawerRow): DrawerOperationDto {
  return {
    id: r.id,
    terminalId: r.terminal_id,
    printerId: r.printer_id,
    reason: r.reason,
    paymentId: r.payment_id,
    channel: r.channel,
    state: r.state,
    pin: r.pin,
    error: r.error,
    createdAt: r.created_at.toISOString(),
    requestedBy: r.requested_by,
  };
}

/**
 * Settles drawer operations that can no longer happen safely: a cloud command never collected in time fails (its job
 * too, so the printer will not get it late); a device operation never executed in time fails.
 */
export async function expireStaleDrawerOperations(tx: Tx, locationId: string): Promise<void> {
  const now = Date.now();
  await tx
    .updateTable("print_jobs")
    .set({ status: "failed", error: "not_collected", finished_at: new Date(now) })
    .where("location_id", "=", locationId)
    .where("kind", "=", "drawer")
    .where("status", "=", "queued")
    .where("created_at", "<", new Date(now - DRAWER_JOB_EXPIRY_MS))
    .execute();
  await tx
    .updateTable("print_jobs")
    .set({ status: "unknown", error: "no_confirmation", finished_at: new Date(now) })
    .where("location_id", "=", locationId)
    .where("kind", "=", "drawer")
    .where("status", "=", "sent")
    .where("sent_at", "<", new Date(now - DRAWER_CONFIRM_WINDOW_MS))
    .execute();
  await syncFromJobs(tx, locationId);
  await tx
    .updateTable("drawer_operations")
    .set({ state: "failed", error: "not_executed", updated_at: new Date(now) })
    .where("location_id", "=", locationId)
    .where("channel", "<>", "cloud")
    .where("state", "=", "queued")
    .where("created_at", "<", new Date(now - DEVICE_CLAIM_WINDOW_MS))
    .execute();
  // A receipt handed to a maker's app that never came back: it may or may not have printed.
  await tx
    .updateTable("receipt_prints")
    .set({ state: "unknown", error: "no_report", updated_at: new Date(now) })
    .where("location_id", "=", locationId)
    .where("channel", "=", "device_app")
    .where("state", "in", ["processing", "sent"])
    .where("updated_at", "<", new Date(now - DEVICE_CLAIM_WINDOW_MS))
    .execute();
  // Claimed by a device that never reported: it may or may not have opened.
  await tx
    .updateTable("drawer_operations")
    .set({ state: "unknown", error: "no_report", updated_at: new Date(now) })
    .where("location_id", "=", locationId)
    .where("channel", "<>", "cloud")
    .where("state", "=", "processing")
    .where("updated_at", "<", new Date(now - DEVICE_CLAIM_WINDOW_MS))
    .execute();
}

const JOB_TO_STATE: Record<string, HardwareOpState> = {
  queued: "queued",
  sent: "sent",
  printed: "confirmed",
  failed: "failed",
  unknown: "unknown",
};

/**
 * Copies cloud print job states onto the drawer operations and receipt prints they carry (only forward: a settled
 * operation never changes again).
 */
export async function syncFromJobs(tx: Tx, locationId: string, printerId?: string): Promise<void> {
  const ops = await tx
    .selectFrom("drawer_operations as d")
    .innerJoin("print_jobs as j", "j.id", "d.print_job_id")
    .select(["d.id", "j.status", "j.error"])
    .where("d.location_id", "=", locationId)
    .where("j.status", "<>", "queued")
    .where((eb) =>
      eb.or([
        eb("d.state", "in", ["queued", "processing", "sent"]),
        // The printer's late result for an operation that had become `unknown`.
        eb.and([eb("d.state", "=", "unknown"), eb("j.status", "in", ["printed", "failed"])]),
      ]),
    )
    .$if(printerId !== undefined, (q) => q.where("j.printer_id", "=", printerId ?? ""))
    .execute();
  for (const o of ops)
    await tx
      .updateTable("drawer_operations")
      .set({ state: JOB_TO_STATE[o.status] ?? "unknown", error: o.error, updated_at: new Date() })
      .where("id", "=", o.id)
      .execute();
  const prints = await tx
    .selectFrom("receipt_prints as rp")
    .innerJoin("print_jobs as j", "j.receipt_print_id", "rp.id")
    .select(["rp.id", "rp.state", "j.status", "j.error"])
    .where("rp.location_id", "=", locationId)
    .where((eb) =>
      eb.or([
        eb("rp.state", "in", ["queued", "processing", "sent"]),
        eb.and([eb("rp.state", "=", "unknown"), eb("j.status", "in", ["printed", "failed"])]),
      ]),
    )
    .$if(printerId !== undefined, (q) => q.where("j.printer_id", "=", printerId ?? ""))
    .execute();
  for (const p of prints) {
    const next = JOB_TO_STATE[p.status] ?? "unknown";
    if (next === p.state) continue;
    await tx
      .updateTable("receipt_prints")
      .set({ state: next, error: p.error, updated_at: new Date() })
      .where("id", "=", p.id)
      .execute();
  }
}

export interface DrawerRequest {
  reason: DrawerReason;
  paymentId?: string | null;
  note?: string | null;
  recoveryOf?: string | null;
}

/**
 * Records a drawer opening for this terminal and, on a cloud printer, queues the command. A `sale` request for a
 * payment that already has one returns the existing operation instead of creating a second.
 */
export async function requestDrawerOpen(
  tx: Tx,
  ctx: StaffContext,
  t: TerminalRow,
  req: DrawerRequest,
): Promise<{ operation: DrawerOperationDto; created: boolean }> {
  if (req.reason === "sale" && req.paymentId) {
    const existing = await drawerQuery(tx, ctx.locationId)
      .where("d.payment_id", "=", req.paymentId)
      .where("d.reason", "=", "sale")
      .executeTakeFirst();
    if (existing) return { operation: drawerDto(existing), created: false };
  }
  if (t.drawer_connection === "none")
    throw Errors.unprocessable("no_drawer", "No cash drawer is set up for this terminal");
  if (req.reason === "refund" && !t.refund_drawer)
    throw Errors.unprocessable(
      "refund_drawer_disabled",
      "Opening the drawer for refunds is turned off for this terminal",
    );
  const printer = await terminalPrinter(tx, ctx, t);
  if (!printer) throw Errors.unprocessable("no_printer", "This terminal has no receipt printer");
  const connection = printerModel(printer.model)?.connection;
  const caps = printerCapabilities(printer.model);
  if (!caps.drawer || !caps.pins.includes(t.drawer_pin))
    throw Errors.unprocessable(
      "drawer_unsupported",
      "This printer connection cannot open a cash drawer",
    );
  if (req.reason !== "sale" && !caps.drawerOnly)
    throw Errors.unprocessable(
      "drawer_needs_print",
      "This printer's app opens the drawer only while printing a receipt",
    );
  if (req.recoveryOf) {
    // Settle what can no longer happen first: an expired recovery counts as failed, not as live.
    await expireStaleDrawerOperations(tx, ctx.locationId);
    // Lock the original so two recoveries of it cannot be created concurrently.
    const original = await tx
      .selectFrom("drawer_operations")
      .select(["id", "state", "terminal_id"])
      .where("id", "=", req.recoveryOf)
      .where("location_id", "=", ctx.locationId)
      .forUpdate()
      .executeTakeFirst();
    // Register isolation: a register recovers only its own drawer's operations.
    if (
      !original ||
      original.terminal_id !== t.id ||
      !["failed", "unknown"].includes(original.state)
    )
      throw Errors.unprocessable(
        "not_recoverable",
        "Only a failed or unconfirmed drawer opening of this register can be recovered",
      );
    // One live recovery per operation: another one is allowed only after every earlier one failed.
    const live = await tx
      .selectFrom("drawer_operations")
      .select("id")
      .where("recovery_of", "=", original.id)
      .where("state", "<>", "failed")
      .executeTakeFirst();
    if (live)
      throw Errors.conflict(
        "already_recovered",
        "This drawer opening was already recovered; check the drawer before opening it again",
      );
  }
  const channel = channelOf(connection);
  if (channel === "dialog") throw Errors.unprocessable("drawer_unsupported");

  let printJobId: string | null = null;
  if (channel === "cloud") {
    const job = await tx
      .insertInto("print_jobs")
      .values({
        tenant_id: ctx.tenantId,
        location_id: ctx.locationId,
        printer_id: printer.id,
        kind: "drawer",
        receipt_id: null,
        receipt_print_id: null,
        drawer_pin: t.drawer_pin,
        width_dots: null,
        height_dots: null,
        raster: null,
        created_by: ctx.userId,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    printJobId = job.id;
  }
  const inserted = await tx
    .insertInto("drawer_operations")
    .values({
      tenant_id: ctx.tenantId,
      location_id: ctx.locationId,
      terminal_id: t.id,
      printer_id: printer.id,
      reason: req.reason,
      payment_id: req.reason === "sale" ? (req.paymentId ?? null) : null,
      recovery_of: req.reason === "recovery" ? (req.recoveryOf ?? null) : null,
      channel,
      pin: t.drawer_pin,
      print_job_id: printJobId,
      note: req.note?.trim() || null,
      requested_by: ctx.userId,
    })
    .onConflict((oc) => oc.column("payment_id").where("reason", "=", "sale").doNothing())
    .returning("id")
    .executeTakeFirst();
  if (!inserted) {
    // A concurrent duplicate won the race: drop our queued command and return theirs.
    if (printJobId) await tx.deleteFrom("print_jobs").where("id", "=", printJobId).execute();
    const existing = await drawerQuery(tx, ctx.locationId)
      .where("d.payment_id", "=", req.paymentId ?? "")
      .where("d.reason", "=", "sale")
      .executeTakeFirstOrThrow();
    return { operation: drawerDto(existing), created: false };
  }
  await recordAudit(tx, ctx, {
    action: "cash_drawer.open_requested",
    targetType: "drawer_operation",
    targetId: inserted.id,
    metadata: {
      reason: req.reason,
      terminalId: t.id,
      printerId: printer.id,
      channel,
      paymentId: req.paymentId ?? null,
      recoveryOf: req.recoveryOf ?? null,
      note: req.note?.trim() || null,
    },
  });
  const row = await drawerQuery(tx, ctx.locationId)
    .where("d.id", "=", inserted.id)
    .executeTakeFirstOrThrow();
  return { operation: drawerDto(row), created: true };
}

export async function getDrawerOperation(
  tx: Tx,
  locationId: string,
  id: string,
): Promise<DrawerOperationDto> {
  await expireStaleDrawerOperations(tx, locationId);
  const row = await drawerQuery(tx, locationId).where("d.id", "=", id).executeTakeFirst();
  if (!row) throw Errors.notFound("drawer operation");
  return drawerDto(row);
}

/**
 * A device takes a queued operation to execute it (maker app / serial port). Succeeds once: a second tab, a reload or
 * a double tap gets `claimed: false` and must not send the command.
 */
export async function claimDrawerOperation(
  tx: Tx,
  ctx: StaffContext,
  t: TerminalRow,
  id: string,
): Promise<{ claimed: boolean; operation: DrawerOperationDto }> {
  await expireStaleDrawerOperations(tx, ctx.locationId);
  const res = await tx
    .updateTable("drawer_operations")
    .set({ state: "processing", updated_at: new Date() })
    .where("id", "=", id)
    .where("location_id", "=", ctx.locationId)
    .where("terminal_id", "=", t.id)
    .where("channel", "<>", "cloud")
    .where("state", "=", "queued")
    .executeTakeFirst();
  const row = await drawerQuery(tx, ctx.locationId)
    .where("d.id", "=", id)
    .where("d.terminal_id", "=", t.id)
    .executeTakeFirst();
  if (!row) throw Errors.notFound("drawer operation");
  return { claimed: res.numUpdatedRows > 0n, operation: drawerDto(row) };
}

/**
 * Allowed forward moves for a device-reported state. `unknown` (no report in time) still accepts the device's late
 * result: it is the truth about what happened, and it never causes a command to be sent.
 */
const FORWARD: Record<HardwareOpState, readonly HardwareOpState[]> = {
  queued: [],
  processing: ["sent", "confirmed", "failed", "unknown"],
  sent: ["confirmed", "failed", "unknown"],
  confirmed: [],
  failed: [],
  unknown: ["confirmed", "failed"],
};

/** Whether the printer's connection reports results at all (only then can a report say `confirmed`). */
async function confirmsResult(
  tx: Tx,
  locationId: string,
  printerId: string | null,
): Promise<boolean> {
  if (!printerId) return false;
  const p = await tx
    .selectFrom("printers")
    .select("model")
    .where("id", "=", printerId)
    .where("location_id", "=", locationId)
    .executeTakeFirst();
  return p ? printerCapabilities(p.model).confirmsResult : false;
}

const cannotConfirm = () =>
  Errors.conflict(
    "cannot_confirm",
    "This connection never reports a result, so it cannot be marked as confirmed",
  );

export async function reportDrawerOperation(
  tx: Tx,
  ctx: StaffContext,
  t: TerminalRow,
  id: string,
  report: HardwareReportDto,
): Promise<DrawerOperationDto> {
  const row = await drawerQuery(tx, ctx.locationId)
    .where("d.id", "=", id)
    .where("d.terminal_id", "=", t.id)
    .executeTakeFirst();
  if (!row) throw Errors.notFound("drawer operation");
  if (row.channel === "cloud")
    throw Errors.conflict("reported_by_printer", "A cloud printer reports this itself");
  if (!FORWARD[row.state].includes(report.state))
    throw Errors.conflict("invalid_transition", "This operation is already settled", {
      state: row.state,
    });
  if (report.state === "confirmed" && !(await confirmsResult(tx, ctx.locationId, row.printer_id)))
    throw cannotConfirm();
  const late = row.state === "unknown";
  await tx
    .updateTable("drawer_operations")
    .set({
      state: report.state,
      error: report.error?.slice(0, 200) ?? null,
      updated_at: new Date(),
    })
    .where("id", "=", id)
    .execute();
  if (report.state === "failed" || report.state === "unknown" || late)
    await recordAudit(tx, ctx, {
      action: late ? "cash_drawer.late_report" : "cash_drawer.open_unconfirmed",
      targetType: "drawer_operation",
      targetId: id,
      metadata: { state: report.state, error: report.error ?? null, reason: row.reason, late },
    });
  return drawerDto({ ...row, state: report.state, error: report.error ?? null });
}

/**
 * After a payment has COMMITTED: the sale's drawer operation for the terminal that took it (its own transaction, so
 * a hardware problem can never undo or repeat the payment). Safe to call again for the same payment: retries and
 * idempotent replays get the same operation back, and a replay that comes later than `SALE_DRAWER_WINDOW_MS` never
 * creates a new opening.
 *
 * `hasReceipt: false` (online orders: no receipt is issued) means nothing will be printed, so only connections that
 * can open the drawer without printing qualify, and the plan says not to print.
 */
export async function hardwareAfterPayment(
  db: Db,
  ctx: StaffContext,
  terminalKey: string | undefined,
  paymentId: string,
  log?: (err: unknown) => void,
  opts: { hasReceipt?: boolean; now?: Date } = {},
): Promise<PaymentHardwareDto | undefined> {
  if (!terminalKey) return undefined;
  const hasReceipt = opts.hasReceipt ?? true;
  try {
    return await withTenantTransaction(db, ctx, async (tx) => {
      const t = await resolveTerminal(tx, ctx, terminalKey);
      if (!t) return undefined;
      const payment = await tx
        .selectFrom("payments")
        .select(["id", "method", "status", "amount_received_yen", "created_at"])
        .where("id", "=", paymentId)
        .where("location_id", "=", ctx.locationId)
        .executeTakeFirst();
      if (!payment) return undefined;
      const autoPrint = hasReceipt && t.auto_print;
      const base = { terminalId: t.id, autoPrint };
      const existing = await drawerQuery(tx, ctx.locationId)
        .where("d.payment_id", "=", paymentId)
        .where("d.reason", "=", "sale")
        .executeTakeFirst();
      // A replay (even after the settings changed) returns the drawer that was opened for this payment.
      if (existing) return { ...base, drawer: drawerDto(existing), drawerSkipped: null };
      const forDrawer: PaymentForDrawer = {
        status: payment.status,
        tenders: [
          { method: payment.method, amountYen: payment.amount_received_yen, status: "completed" },
        ],
      };
      const printer = await terminalPrinter(tx, ctx, t);
      const decision = saleDrawerDecision(
        forDrawer,
        {
          autoDrawer: t.auto_drawer,
          autoPrint,
          drawerConnection: t.drawer_connection,
          drawerPin: t.drawer_pin,
        },
        printer ? printerCapabilities(printer.model) : null,
      );
      if (!decision.open) return { ...base, drawer: null, drawerSkipped: decision.skipped };
      const now = (opts.now ?? new Date()).getTime();
      if (now - payment.created_at.getTime() > SALE_DRAWER_WINDOW_MS)
        return { ...base, drawer: null, drawerSkipped: "stale" };
      const { operation } = await requestDrawerOpen(tx, ctx, t, { reason: "sale", paymentId });
      return { ...base, drawer: operation, drawerSkipped: null };
    });
  } catch (err) {
    log?.(err);
    // The payment stands; tell the register that its drawer was NOT handled, so staff open it by hand if needed.
    const id = KEY_RE.exec(terminalKey)?.[1];
    return id
      ? { terminalId: id.toLowerCase(), drawer: null, drawerSkipped: "error", autoPrint: false }
      : undefined;
  }
}

// ---------------------------------------------------------------- receipt prints

type PrintRow = {
  id: string;
  receipt_id: string;
  kind: "original" | "reprint";
  copy_no: number;
  channel: HardwareChannel;
  state: HardwareOpState;
  auto: boolean;
  printer_id: string | null;
  error: string | null;
  created_at: Date;
};

function printDto(r: PrintRow): ReceiptPrintDto {
  return {
    id: r.id,
    receiptId: r.receipt_id,
    kind: r.kind,
    copyNo: r.copy_no,
    channel: r.channel,
    state: r.state,
    auto: r.auto,
    printerId: r.printer_id,
    error: r.error,
    createdAt: r.created_at.toISOString(),
  };
}

const PRINT_COLUMNS = [
  "id",
  "receipt_id",
  "kind",
  "copy_no",
  "channel",
  "state",
  "auto",
  "printer_id",
  "error",
  "created_at",
] as const;

export async function listReceiptPrints(
  tx: Tx,
  locationId: string,
  receiptId: string,
): Promise<ReceiptPrintDto[]> {
  await expireStaleDrawerOperations(tx, locationId);
  const rows = await tx
    .selectFrom("receipt_prints")
    .select(PRINT_COLUMNS)
    .where("receipt_id", "=", receiptId)
    .where("location_id", "=", locationId)
    .orderBy("created_at")
    .execute();
  return rows.map(printDto);
}

/**
 * Records that a receipt is about to be printed and decides whether it is the original or a reprint (the printed
 * mark depends on it). A reprint never creates a payment, never changes the receipt and never carries a drawer
 * command. At most one automatic print per receipt.
 */
export async function createReceiptPrint(
  tx: Tx,
  ctx: StaffContext,
  receiptId: string,
  input: ReceiptPrintInputDto,
  terminal: TerminalRow | null,
): Promise<ReceiptPrintDto> {
  const receipt = await tx
    .selectFrom("receipts")
    .select(["id", "receipt_no"])
    .where("id", "=", receiptId)
    .where("location_id", "=", ctx.locationId)
    .executeTakeFirst();
  if (!receipt) throw Errors.notFound("receipt");
  // Serializes prints of one receipt (receipts are immutable, so no row lock on them).
  await sql`SELECT pg_advisory_xact_lock(hashtext(${`receipt-print:${receiptId}`}))`.execute(tx);
  if (input.printerId) {
    const p = await tx
      .selectFrom("printers")
      .select("model")
      .where("id", "=", input.printerId)
      .where("location_id", "=", ctx.locationId)
      .executeTakeFirst();
    if (!p) throw Errors.notFound("printer");
    if (channelOf(printerModel(p.model)?.connection) !== input.channel)
      throw Errors.validation({ channel: "does not match the printer" });
  } else if (input.channel !== "dialog") {
    // Only the print dialog works without a saved printer; every other channel is a specific printer.
    throw Errors.validation({ printerId: "required unless printing through the print dialog" });
  }
  await syncFromJobs(tx, ctx.locationId);
  const prior = await tx
    .selectFrom("receipt_prints")
    .select(["kind", "copy_no", "state", "auto", "created_at"])
    .where("receipt_id", "=", receiptId)
    .execute();
  if (input.auto && prior.some((p) => p.auto))
    throw Errors.conflict("already_auto_printed", "This receipt was already printed automatically");
  // A double tap / double click: the print just requested is still the one in flight (serialized by the lock above).
  const now = Date.now();
  if (prior.some((p) => p.state !== "failed" && now - p.created_at.getTime() < REPRINT_DEBOUNCE_MS))
    throw Errors.conflict("print_in_progress", "This receipt is being printed; wait a moment");
  const hasOriginal = prior.some((p) => p.state !== "failed");
  const kind = hasOriginal ? "reprint" : "original";
  const copyNo = hasOriginal ? Math.max(0, ...prior.map((p) => p.copy_no)) + 1 : 0;
  const row = await tx
    .insertInto("receipt_prints")
    .values({
      tenant_id: ctx.tenantId,
      location_id: ctx.locationId,
      receipt_id: receiptId,
      kind,
      copy_no: copyNo,
      auto: input.auto === true,
      channel: input.channel,
      terminal_id: terminal?.id ?? null,
      printer_id: input.printerId ?? null,
      // The print dialog gives no result at all: handed to the browser is as far as anyone can know.
      state:
        input.channel === "dialog" ? "sent" : input.channel === "cloud" ? "queued" : "processing",
      requested_by: ctx.userId,
    })
    .returning(PRINT_COLUMNS)
    .executeTakeFirstOrThrow();
  await recordAudit(tx, ctx, {
    action: kind === "reprint" ? "receipt.reprinted" : "receipt.printed",
    targetType: "receipt",
    targetId: receiptId,
    metadata: {
      receiptNo: receipt.receipt_no,
      receiptPrintId: row.id,
      copyNo,
      channel: input.channel,
      printerId: input.printerId ?? null,
      terminalId: terminal?.id ?? null,
      auto: input.auto === true,
    },
  });
  return printDto(row);
}

export async function reportReceiptPrint(
  tx: Tx,
  ctx: StaffContext,
  id: string,
  report: HardwareReportDto,
  terminal: TerminalRow | null,
): Promise<ReceiptPrintDto> {
  const row = await tx
    .selectFrom("receipt_prints")
    .select([...PRINT_COLUMNS, "terminal_id"])
    .where("id", "=", id)
    .where("location_id", "=", ctx.locationId)
    .executeTakeFirst();
  if (!row) throw Errors.notFound("receipt print");
  // A print made on a registered terminal is reported only by that terminal (the device that ran it).
  if (row.terminal_id !== null && row.terminal_id !== terminal?.id) throw terminalNotRecognized();
  if (row.channel === "cloud")
    throw Errors.conflict("reported_by_printer", "A cloud printer reports this itself");
  // The print dialog gives no result: "handed to the browser" is final.
  if (row.channel === "dialog")
    throw Errors.conflict("invalid_transition", "A print dialog never reports a result", {
      state: row.state,
    });
  if (!FORWARD[row.state].includes(report.state))
    throw Errors.conflict("invalid_transition", "This print is already settled", {
      state: row.state,
    });
  if (report.state === "confirmed" && !(await confirmsResult(tx, ctx.locationId, row.printer_id)))
    throw cannotConfirm();
  await tx
    .updateTable("receipt_prints")
    .set({
      state: report.state,
      error: report.error?.slice(0, 200) ?? null,
      updated_at: new Date(),
    })
    .where("id", "=", id)
    .execute();
  return printDto({ ...row, state: report.state, error: report.error ?? null });
}

/** Issued receipts, newest first (transaction history), with how often and how well each was printed. */
export async function listReceiptHistory(
  tx: Tx,
  locationId: string,
  opts: { beforeNo?: number | undefined; limit: number },
): Promise<{ receipts: ReceiptHistoryItemDto[]; nextCursor: string | null }> {
  await syncFromJobs(tx, locationId);
  const rows = await tx
    .selectFrom("receipts as r")
    .select((eb) => [
      "r.id",
      "r.receipt_no",
      "r.issued_at",
      "r.body",
      eb
        .selectFrom("receipt_prints as rp")
        .select((e) => e.fn.countAll<string>().as("n"))
        .whereRef("rp.receipt_id", "=", "r.id")
        .as("print_count"),
      eb
        .selectFrom("receipt_prints as rp")
        .select("rp.state")
        .whereRef("rp.receipt_id", "=", "r.id")
        .orderBy("rp.created_at", "desc")
        .limit(1)
        .as("last_state"),
    ])
    .where("r.location_id", "=", locationId)
    .$if(opts.beforeNo !== undefined, (q) => q.where("r.receipt_no", "<", opts.beforeNo ?? 0))
    .orderBy("r.receipt_no", "desc")
    .limit(opts.limit + 1)
    .execute();
  const page = rows.slice(0, opts.limit);
  return {
    receipts: page.map((r) => {
      const body = r.body as { tableName?: string; totalYen?: number };
      return {
        id: r.id,
        receiptNo: r.receipt_no,
        issuedAt: r.issued_at.toISOString(),
        tableName: body.tableName ?? "",
        totalYen: body.totalYen ?? 0,
        paymentMethod: "cash",
        printCount: Number(r.print_count ?? 0),
        lastPrintState: r.last_state ?? null,
      };
    }),
    nextCursor: rows.length > opts.limit ? String(page[page.length - 1]?.receipt_no ?? "") : null,
  };
}
