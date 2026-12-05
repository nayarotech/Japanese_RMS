/**
 * Restaurant settings (Phase 3A, audit B-06): what an owner configures in the RMS without FORRES or SQL.
 *
 * Scope and ownership:
 * - Restaurant information (`tenants`: display name, legal name, contact): ONE source of truth shared with the FORRES
 *   console, protected by the same `tenants.version`, so a stale save on either side is refused, never overwritten.
 *   Restaurant-wide: only an owner of EVERY branch of the restaurant may change it. Status, plan, brand, ids and
 *   FORRES's internal notes are never writable (or readable) here.
 * - Branch information (`locations`: name, address, phone) and operational preferences (QR ordering on/off, default
 *   opening cash for the day close), receipt display, opening hours and special days: always the branch of the
 *   CURRENT session (chosen at sign-in). There is no branch id in these requests, so a guessed id cannot reach another
 *   branch.
 * - Time zone, tax mode (prices incl./excl. tax) and rounding are READ-ONLY: changing them alters calculations and
 *   schedules and is pending FORRES/accountant approval. Tax rates: standard/reduced cannot be changed or removed;
 *   an owner may add a rate (no duplicates) and remove an UNUSED custom rate. Rates are never edited in place, and
 *   order lines and receipts keep their own snapshots, so history never changes.
 *
 * Every change: `settings.view`/`settings.manage` checked here (service boundary, not only routes), optimistic
 * concurrency per section, one transaction with its audit event (actor, tenant, branch, session, request, fields).
 */
import { sql } from "kysely";
import { z } from "zod";
import type { AppDeps } from "../../../app/deps.js";
import { serverNow } from "../../../app/deps.js";
import { type Tx, withTenantTransaction } from "../../../infrastructure/database/db.js";
import { AppError, Errors } from "../../../shared/errors/app-error.js";
import {
  addLocalDays,
  formatMinutes,
  localParts,
  minutesOfDay,
} from "../../../shared/time/zoned.js";
import type { StaffContext } from "../../../shared/types/access-context.js";
import { recordAudit } from "../../audit/index.js";
import { permissionsFor, requirePermission } from "../../authorization/index.js";
import { hasFeature, resolveEntitlements } from "../../entitlements/index.js";
import {
  type SpecialDay,
  type WeeklyPeriod,
  operatingStatusAt,
  validateSpecialDay,
  validateWeekly,
} from "../domain/operating-hours.js";

const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";

// ---------------------------------------------------------------- shared validation

const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const phone = z
  .string()
  .trim()
  .regex(/^[0-9+() -]{6,30}$/, "digits, spaces, + ( ) -");
const hhmm = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/, "HH:MM");
const Period = z.strictObject({ startTime: hhmm, endTime: hhmm });
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
  }, "invalid date");
const version = z.int().min(1);
const atLeastOneChange = (v: object) => Object.keys(v).length > 1;

export const RestaurantInput = z
  .strictObject({
    version,
    name: text(1, 120).optional(),
    legalName: text(1, 200).nullish(),
    contactName: text(1, 80).nullish(),
    contactEmail: z.email().max(254).nullish(),
    contactPhone: phone.nullish(),
  })
  .refine(atLeastOneChange, "at least one field to change");

export const BranchInput = z
  .strictObject({
    version,
    name: text(1, 80).optional(),
    address: text(1, 300).nullish(),
    phone: phone.nullish(),
    qrOrderingEnabled: z.boolean().optional(),
    defaultOpeningFloatYen: z.int().min(0).max(10_000_000).optional(),
  })
  .refine(atLeastOneChange, "at least one field to change");

export const HoursInput = z.strictObject({
  version,
  weekly: z.array(Period.extend({ dayOfWeek: z.int().min(0).max(6) })).max(42),
});

export const SpecialDayInput = z.strictObject({
  date: isoDate,
  closed: z.boolean(),
  periods: z.array(Period).max(6),
  note: text(1, 200).nullish(),
});
export const SpecialDayUpdate = SpecialDayInput.omit({ date: true }).extend({ version });
export const VersionInput = z.strictObject({ version });

export const ReceiptInput = z
  .strictObject({
    version,
    header: z.string().trim().max(500).nullish(),
    footer: z.string().trim().max(500).nullish(),
    showRestaurantName: z.boolean().optional(),
    showAddress: z.boolean().optional(),
    showPhone: z.boolean().optional(),
  })
  .refine(atLeastOneChange, "at least one field to change");

export const TaxRateInput = z.strictObject({ rateBp: z.int().min(0).max(10_000) });

// ---------------------------------------------------------------- helpers

const conflict = (currentVersion: number) =>
  Errors.conflict("version_conflict", "These settings were changed by someone else", {
    currentVersion,
  });

const hm = (t: string) => formatMinutes(minutesOfDay(t));

function run<T>(
  deps: AppDeps,
  ctx: StaffContext,
  permission: "settings.view" | "settings.manage",
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  requirePermission(ctx, permission);
  return withTenantTransaction(deps.db, { tenantId: ctx.tenantId }, fn);
}

function audit(
  tx: Tx,
  ctx: StaffContext,
  action: string,
  target: { type: string; id: string },
  metadata: Record<string, unknown>,
) {
  return recordAudit(tx, ctx, {
    action,
    targetType: target.type,
    targetId: target.id,
    // The session is recorded so a change can be traced to the device/sign-in that made it.
    metadata: { ...metadata, sessionId: ctx.sessionId },
  });
}

/**
 * Restaurant-wide changes need authority over the whole restaurant: an active membership granting settings.manage at
 * EVERY branch. Owning one branch of a multi-branch restaurant does not let you rename the restaurant.
 */
async function canManageRestaurant(tx: Tx, ctx: StaffContext): Promise<boolean> {
  if (!ctx.permissions.has("settings.manage")) return false;
  const [branches, memberships] = await Promise.all([
    tx.selectFrom("locations").select("id").where("tenant_id", "=", ctx.tenantId).execute(),
    tx
      .selectFrom("location_memberships")
      .select(["location_id", "role"])
      .where("tenant_id", "=", ctx.tenantId)
      .where("user_id", "=", ctx.userId)
      .where("status", "=", "active")
      .execute(),
  ]);
  const managed = new Set(
    memberships
      .filter((m) => permissionsFor(m.role).has("settings.manage"))
      .map((m) => m.location_id),
  );
  return branches.length > 0 && branches.every((b) => managed.has(b.id));
}

async function lockBranch(tx: Tx, ctx: StaffContext) {
  const row = await tx
    .selectFrom("locations")
    .selectAll()
    .where("id", "=", ctx.locationId)
    .where("tenant_id", "=", ctx.tenantId)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw Errors.notFound("branch");
  return row;
}

async function weeklyOf(tx: Tx, locationId: string): Promise<WeeklyPeriod[]> {
  const rows = await tx
    .selectFrom("location_operating_hours")
    .select(["day_of_week", "start_time", "end_time"])
    .where("location_id", "=", locationId)
    .orderBy("day_of_week")
    .orderBy("start_time")
    .execute();
  return rows.map((r) => ({
    dayOfWeek: r.day_of_week,
    startTime: hm(r.start_time),
    endTime: hm(r.end_time),
  }));
}

interface SpecialDayView extends SpecialDay {
  id: string;
  note: string | null;
  version: number;
}

async function specialDaysOf(
  tx: Tx,
  locationId: string,
  opts: { from?: string; ids?: string[] },
): Promise<SpecialDayView[]> {
  let q = tx
    .selectFrom("location_special_days")
    .select([
      "id",
      sql<string>`to_char(service_date, 'YYYY-MM-DD')`.as("date"),
      "is_closed",
      "note",
      "version",
    ])
    .where("location_id", "=", locationId);
  if (opts.from) q = q.where("service_date", ">=", opts.from);
  if (opts.ids)
    q = q.where("id", "in", opts.ids.length ? opts.ids : ["00000000-0000-0000-0000-000000000000"]);
  const days = await q.orderBy("service_date").limit(366).execute();
  const hours = days.length
    ? await tx
        .selectFrom("location_special_day_hours")
        .select(["special_day_id", "start_time", "end_time"])
        .where(
          "special_day_id",
          "in",
          days.map((d) => d.id),
        )
        .orderBy("start_time")
        .execute()
    : [];
  return days.map((d) => ({
    id: d.id,
    date: d.date,
    closed: d.is_closed,
    note: d.note,
    version: d.version,
    periods: hours
      .filter((h) => h.special_day_id === d.id)
      .map((h) => ({ startTime: hm(h.start_time), endTime: hm(h.end_time) })),
  }));
}

/** Branch-local calendar date of `instant`, `offsetDays` later ("YYYY-MM-DD"; calendar days, DST-safe). */
function localDate(instant: Date, timeZone: string, offsetDays = 0): string {
  const p = addLocalDays(localParts(instant, timeZone), offsetDays);
  return `${String(p.year)}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

async function taxRatesOf(tx: Tx, locationId: string) {
  const rates = await tx
    .selectFrom("tax_rates")
    .select(["id", "code", "rate_bp"])
    .where("location_id", "=", locationId)
    .orderBy("rate_bp", "desc")
    .orderBy("code")
    .execute();
  const usage = await tx
    .selectFrom("menu_items")
    .select(["tax_rate_id", "takeout_tax_rate_id"])
    .where("location_id", "=", locationId)
    .execute();
  return rates.map((r) => {
    const menuItems = usage.filter(
      (u) => u.tax_rate_id === r.id || u.takeout_tax_rate_id === r.id,
    ).length;
    const kind = r.code === "standard" || r.code === "reduced" ? r.code : "custom";
    return {
      id: r.id,
      code: r.code,
      kind,
      rateBp: r.rate_bp,
      menuItems,
      // Standard/reduced are the provisioned defaults (protected); a custom rate can go once nothing uses it.
      removable: kind === "custom" && menuItems === 0,
    };
  });
}

// ---------------------------------------------------------------- read

export async function getSettings(deps: AppDeps, ctx: StaffContext) {
  const now = serverNow(deps);
  return run(deps, ctx, "settings.view", async (tx) => {
    const [tenant, branch, entitlements, rates, weekly, restaurantWide] = await Promise.all([
      tx
        .selectFrom("tenants")
        .select([
          "id",
          "name",
          "legal_name",
          "contact_name",
          "contact_email",
          "contact_phone",
          "status",
          "version",
        ])
        .where("id", "=", ctx.tenantId)
        .executeTakeFirstOrThrow(),
      tx
        .selectFrom("locations")
        .selectAll()
        .where("id", "=", ctx.locationId)
        .executeTakeFirstOrThrow(),
      resolveEntitlements(tx, ctx.locationId),
      taxRatesOf(tx, ctx.locationId),
      weeklyOf(tx, ctx.locationId),
      canManageRestaurant(tx, ctx),
    ]);
    const specials = await specialDaysOf(tx, ctx.locationId, {
      from: localDate(now, branch.time_zone, -30),
    });
    const status = operatingStatusAt(
      weekly,
      new Map(specials.map((s) => [s.date, s])),
      now,
      branch.time_zone,
    );
    const canManage = ctx.permissions.has("settings.manage");
    return {
      permissions: { canManage, canManageRestaurant: restaurantWide },
      restaurant: {
        name: tenant.name,
        legalName: tenant.legal_name,
        contactName: tenant.contact_name,
        contactEmail: tenant.contact_email,
        contactPhone: tenant.contact_phone,
        status: tenant.status,
        version: tenant.version,
      },
      // FORRES-managed: shown read-only.
      subscription: { planCode: entitlements.planCode, status: entitlements.status },
      branch: {
        id: branch.id,
        name: branch.name,
        address: branch.address,
        phone: branch.phone,
        timeZone: branch.time_zone,
        version: branch.version,
      },
      preferences: {
        qrOrderingEnabled: branch.qr_ordering_enabled,
        qrOrderingEntitled: entitlements.features.has("table_qr_ordering"),
        defaultOpeningFloatYen: branch.default_opening_float_yen,
        version: branch.version,
      },
      hours: {
        weekly,
        version: branch.hours_version,
        specialDays: specials,
        today: localDate(now, branch.time_zone),
        status,
      },
      tax: {
        pricesIncludeTax: branch.prices_include_tax,
        rounding: branch.tax_rounding,
        rates,
      },
      receipt: {
        header: branch.receipt_header,
        footer: branch.receipt_footer,
        showRestaurantName: branch.receipt_show_restaurant_name,
        showAddress: branch.receipt_show_address,
        showPhone: branch.receipt_show_phone,
        version: branch.receipt_version,
      },
    };
  });
}

// ---------------------------------------------------------------- restaurant (tenant-wide)

const RESTAURANT_COLUMNS = {
  name: "name",
  legalName: "legal_name",
  contactName: "contact_name",
  contactEmail: "contact_email",
  contactPhone: "contact_phone",
} as const;
/** Contact values are personal data: the audit trail records that they changed, not their values. */
const PERSONAL = new Set(["contactName", "contactEmail", "contactPhone"]);

export async function updateRestaurant(
  deps: AppDeps,
  ctx: StaffContext,
  input: z.infer<typeof RestaurantInput>,
): Promise<{ version: number; changed: string[] }> {
  const now = serverNow(deps);
  return run(deps, ctx, "settings.manage", async (tx) => {
    if (!(await canManageRestaurant(tx, ctx)))
      throw new AppError(
        403,
        "restaurant_wide_permission_required",
        "Only an owner of every branch can change restaurant-wide information",
      );
    const current = await tx
      .selectFrom("tenants")
      .select(["id", "version", "status", ...Object.values(RESTAURANT_COLUMNS)])
      .where("id", "=", ctx.tenantId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    if (current.version !== input.version) throw conflict(current.version);
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    const set: Record<string, string | null> = {};
    for (const [field, column] of Object.entries(RESTAURANT_COLUMNS) as [
      keyof typeof RESTAURANT_COLUMNS,
      (typeof RESTAURANT_COLUMNS)[keyof typeof RESTAURANT_COLUMNS],
    ][]) {
      const value = input[field];
      if (value === undefined) continue;
      const next = value === "" ? null : value;
      if (current[column] === next) continue;
      if (!PERSONAL.has(field)) {
        before[field] = current[column];
        after[field] = next;
      }
      set[column] = next;
    }
    const changed = Object.keys(set).map(
      (c) => Object.entries(RESTAURANT_COLUMNS).find(([, col]) => col === c)?.[0] ?? c,
    );
    if (changed.length === 0) return { version: current.version, changed };
    if (set["name"] === null) throw Errors.validation({ name: "required" });
    const updated = await tx
      .updateTable("tenants")
      .set((eb) => ({ ...set, updated_at: now, version: eb("version", "+", 1) }))
      .where("id", "=", ctx.tenantId)
      .where("version", "=", input.version)
      .returning("version")
      .executeTakeFirstOrThrow();
    await audit(
      tx,
      ctx,
      "settings.restaurant.updated",
      { type: "tenant", id: ctx.tenantId },
      { category: "restaurant", fields: changed, before, after },
    );
    return { version: updated.version, changed };
  });
}

// ---------------------------------------------------------------- branch + preferences (current branch only)

export async function updateBranch(
  deps: AppDeps,
  ctx: StaffContext,
  input: z.infer<typeof BranchInput>,
): Promise<{ version: number; changed: string[] }> {
  const now = serverNow(deps);
  return run(deps, ctx, "settings.manage", async (tx) => {
    const current = await lockBranch(tx, ctx);
    if (current.version !== input.version) throw conflict(current.version);
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    const set: Record<string, string | boolean | number | null> = {};
    const change = (field: string, column: string, prev: unknown, next: unknown) => {
      if (next === undefined || prev === next) return;
      before[field] = prev;
      after[field] = next;
      set[column] = next as string | boolean | number | null;
    };
    change("name", "name", current.name, input.name);
    change("address", "address", current.address, input.address === "" ? null : input.address);
    change("phone", "phone", current.phone, input.phone === "" ? null : input.phone);
    change(
      "qrOrderingEnabled",
      "qr_ordering_enabled",
      current.qr_ordering_enabled,
      input.qrOrderingEnabled,
    );
    change(
      "defaultOpeningFloatYen",
      "default_opening_float_yen",
      current.default_opening_float_yen,
      input.defaultOpeningFloatYen,
    );
    const changed = Object.keys(after);
    if (changed.length === 0) return { version: current.version, changed };
    // A preference cannot switch on something the plan does not include: entitlements stay authoritative.
    if (
      after["qrOrderingEnabled"] === true &&
      !(await hasFeature(tx, ctx.locationId, "table_qr_ordering"))
    )
      throw Errors.notEntitled("table_qr_ordering");
    const updated = await tx
      .updateTable("locations")
      .set((eb) => ({
        ...set,
        version: eb("version", "+", 1),
        settings_updated_at: now,
        settings_updated_by: ctx.userId,
      }))
      .where("id", "=", ctx.locationId)
      .where("version", "=", input.version)
      .returning("version")
      .executeTakeFirstOrThrow();
    const PREFERENCES = new Set(["qrOrderingEnabled", "defaultOpeningFloatYen"]);
    const prefs = changed.filter((f) => PREFERENCES.has(f));
    const info = changed.filter((f) => !PREFERENCES.has(f));
    const pick = (o: Record<string, unknown>, keys: string[]) =>
      Object.fromEntries(keys.map((k) => [k, o[k]]));
    if (info.length)
      await audit(
        tx,
        ctx,
        "settings.branch.updated",
        { type: "location", id: ctx.locationId },
        { category: "branch", fields: info, before: pick(before, info), after: pick(after, info) },
      );
    if (prefs.length)
      await audit(
        tx,
        ctx,
        "settings.preferences.updated",
        { type: "location", id: ctx.locationId },
        {
          category: "preferences",
          fields: prefs,
          before: pick(before, prefs),
          after: pick(after, prefs),
        },
      );
    return { version: updated.version, changed };
  });
}

// ---------------------------------------------------------------- opening hours

export async function replaceWeeklyHours(
  deps: AppDeps,
  ctx: StaffContext,
  input: z.infer<typeof HoursInput>,
): Promise<{ version: number }> {
  const problem = validateWeekly(input.weekly);
  if (problem) throw Errors.validation({ hours: problem });
  const now = serverNow(deps);
  return run(deps, ctx, "settings.manage", async (tx) => {
    const branch = await lockBranch(tx, ctx);
    if (branch.hours_version !== input.version) throw conflict(branch.hours_version);
    const before = await weeklyOf(tx, ctx.locationId);
    await tx
      .deleteFrom("location_operating_hours")
      .where("location_id", "=", ctx.locationId)
      .execute();
    if (input.weekly.length)
      await tx
        .insertInto("location_operating_hours")
        .values(
          input.weekly.map((p) => ({
            tenant_id: ctx.tenantId,
            location_id: ctx.locationId,
            day_of_week: p.dayOfWeek,
            start_time: p.startTime,
            end_time: p.endTime,
          })),
        )
        .execute();
    const updated = await tx
      .updateTable("locations")
      .set((eb) => ({
        hours_version: eb("hours_version", "+", 1),
        settings_updated_at: now,
        settings_updated_by: ctx.userId,
      }))
      .where("id", "=", ctx.locationId)
      .returning("hours_version")
      .executeTakeFirstOrThrow();
    await audit(
      tx,
      ctx,
      "settings.hours.updated",
      { type: "location", id: ctx.locationId },
      { category: "hours", before: { weekly: before }, after: { weekly: input.weekly } },
    );
    return { version: updated.hours_version };
  });
}

async function writeSpecialHours(
  tx: Tx,
  ctx: StaffContext,
  specialDayId: string,
  periods: z.infer<typeof SpecialDayInput>["periods"],
) {
  await tx
    .deleteFrom("location_special_day_hours")
    .where("special_day_id", "=", specialDayId)
    .execute();
  if (periods.length)
    await tx
      .insertInto("location_special_day_hours")
      .values(
        periods.map((p) => ({
          tenant_id: ctx.tenantId,
          special_day_id: specialDayId,
          start_time: p.startTime,
          end_time: p.endTime,
        })),
      )
      .execute();
}

export async function createSpecialDay(
  deps: AppDeps,
  ctx: StaffContext,
  input: z.infer<typeof SpecialDayInput>,
): Promise<SpecialDayView> {
  const problem = validateSpecialDay(input);
  if (problem) throw Errors.validation({ hours: problem });
  const now = serverNow(deps);
  return run(deps, ctx, "settings.manage", async (tx) => {
    const branch = await lockBranch(tx, ctx);
    // Branch-local dates: today .. two years ahead (past dates have no effect).
    if (
      input.date < localDate(now, branch.time_zone) ||
      input.date > localDate(now, branch.time_zone, 731)
    )
      throw Errors.validation({ date: "out_of_range" });
    let id: string;
    try {
      id = (
        await tx
          .insertInto("location_special_days")
          .values({
            tenant_id: ctx.tenantId,
            location_id: ctx.locationId,
            service_date: input.date,
            is_closed: input.closed,
            note: input.note ?? null,
            created_by: ctx.userId,
            updated_by: ctx.userId,
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    } catch (err) {
      if ((err as { code?: string }).code === UNIQUE_VIOLATION)
        throw Errors.conflict("special_day_exists", "This date already has special hours");
      throw err;
    }
    await writeSpecialHours(tx, ctx, id, input.periods);
    await audit(
      tx,
      ctx,
      "settings.special_day.created",
      { type: "location_special_day", id },
      {
        category: "hours",
        after: {
          date: input.date,
          closed: input.closed,
          periods: input.periods,
          note: input.note ?? null,
        },
      },
    );
    const [view] = await specialDaysOf(tx, ctx.locationId, { ids: [id] });
    if (!view) throw Errors.notFound("special day");
    return view;
  });
}

async function lockSpecialDay(tx: Tx, ctx: StaffContext, id: string, expected: number) {
  const day = (await specialDaysOf(tx, ctx.locationId, { ids: [id] }))[0];
  if (!day) throw Errors.notFound("special day");
  const locked = await tx
    .selectFrom("location_special_days")
    .select("version")
    .where("id", "=", id)
    .where("location_id", "=", ctx.locationId)
    .forUpdate()
    .executeTakeFirstOrThrow();
  if (locked.version !== expected) throw conflict(locked.version);
  return day;
}

export async function updateSpecialDay(
  deps: AppDeps,
  ctx: StaffContext,
  id: string,
  input: z.infer<typeof SpecialDayUpdate>,
): Promise<SpecialDayView> {
  const problem = validateSpecialDay(input);
  if (problem) throw Errors.validation({ hours: problem });
  const now = serverNow(deps);
  return run(deps, ctx, "settings.manage", async (tx) => {
    const before = await lockSpecialDay(tx, ctx, id, input.version);
    await tx
      .updateTable("location_special_days")
      .set((eb) => ({
        is_closed: input.closed,
        note: input.note ?? null,
        version: eb("version", "+", 1),
        updated_by: ctx.userId,
        updated_at: now,
      }))
      .where("id", "=", id)
      .execute();
    await writeSpecialHours(tx, ctx, id, input.periods);
    await audit(
      tx,
      ctx,
      "settings.special_day.updated",
      { type: "location_special_day", id },
      {
        category: "hours",
        before: {
          date: before.date,
          closed: before.closed,
          periods: before.periods,
          note: before.note,
        },
        after: {
          date: before.date,
          closed: input.closed,
          periods: input.periods,
          note: input.note ?? null,
        },
      },
    );
    const [view] = await specialDaysOf(tx, ctx.locationId, { ids: [id] });
    if (!view) throw Errors.notFound("special day");
    return view;
  });
}

export async function deleteSpecialDay(
  deps: AppDeps,
  ctx: StaffContext,
  id: string,
  input: z.infer<typeof VersionInput>,
): Promise<void> {
  await run(deps, ctx, "settings.manage", async (tx) => {
    const before = await lockSpecialDay(tx, ctx, id, input.version);
    await tx.deleteFrom("location_special_days").where("id", "=", id).execute();
    await audit(
      tx,
      ctx,
      "settings.special_day.deleted",
      { type: "location_special_day", id },
      {
        category: "hours",
        before: {
          date: before.date,
          closed: before.closed,
          periods: before.periods,
          note: before.note,
        },
      },
    );
  });
}

// ---------------------------------------------------------------- tax rates

export async function createTaxRate(
  deps: AppDeps,
  ctx: StaffContext,
  input: z.infer<typeof TaxRateInput>,
): Promise<{ id: string; code: string; rateBp: number }> {
  return run(deps, ctx, "settings.manage", async (tx) => {
    await lockBranch(tx, ctx); // serializes rate changes of this branch
    const same = await tx
      .selectFrom("tax_rates")
      .select("code")
      .where("location_id", "=", ctx.locationId)
      .where("rate_bp", "=", input.rateBp)
      .executeTakeFirst();
    if (same)
      throw Errors.conflict("tax_rate_exists", "A tax rate with this percentage already exists", {
        code: same.code,
      });
    const row = await tx
      .insertInto("tax_rates")
      .values({
        tenant_id: ctx.tenantId,
        location_id: ctx.locationId,
        code: `custom_${String(input.rateBp)}`,
        rate_bp: input.rateBp,
      })
      .returning(["id", "code", "rate_bp"])
      .executeTakeFirstOrThrow();
    await audit(
      tx,
      ctx,
      "settings.tax_rate.created",
      { type: "tax_rate", id: row.id },
      { category: "tax", after: { code: row.code, rateBp: row.rate_bp } },
    );
    return { id: row.id, code: row.code, rateBp: row.rate_bp };
  });
}

export async function deleteTaxRate(deps: AppDeps, ctx: StaffContext, id: string): Promise<void> {
  await run(deps, ctx, "settings.manage", async (tx) => {
    await lockBranch(tx, ctx);
    const rate = (await taxRatesOf(tx, ctx.locationId)).find((r) => r.id === id);
    if (!rate) throw Errors.notFound("tax rate");
    if (rate.kind !== "custom")
      throw Errors.conflict("tax_rate_protected", "Standard and reduced rates cannot be removed");
    if (rate.menuItems > 0)
      throw Errors.conflict("tax_rate_in_use", "Menu items still use this tax rate", {
        menuItems: rate.menuItems,
      });
    try {
      await tx
        .deleteFrom("tax_rates")
        .where("id", "=", id)
        .where("location_id", "=", ctx.locationId)
        .execute();
    } catch (err) {
      // Any other reference (now or in the future) keeps the rate: the database is the final guard.
      if ((err as { code?: string }).code === FOREIGN_KEY_VIOLATION)
        throw Errors.conflict("tax_rate_in_use", "This tax rate is still referenced");
      throw err;
    }
    await audit(
      tx,
      ctx,
      "settings.tax_rate.deleted",
      { type: "tax_rate", id },
      { category: "tax", before: { code: rate.code, rateBp: rate.rateBp } },
    );
  });
}

// ---------------------------------------------------------------- receipt display (future receipts only)

export async function updateReceipt(
  deps: AppDeps,
  ctx: StaffContext,
  input: z.infer<typeof ReceiptInput>,
): Promise<{ version: number; changed: string[] }> {
  const now = serverNow(deps);
  return run(deps, ctx, "settings.manage", async (tx) => {
    const current = await lockBranch(tx, ctx);
    if (current.receipt_version !== input.version) throw conflict(current.receipt_version);
    const fields = [
      [
        "header",
        "receipt_header",
        current.receipt_header,
        input.header === "" ? null : input.header,
      ],
      [
        "footer",
        "receipt_footer",
        current.receipt_footer,
        input.footer === "" ? null : input.footer,
      ],
      [
        "showRestaurantName",
        "receipt_show_restaurant_name",
        current.receipt_show_restaurant_name,
        input.showRestaurantName,
      ],
      ["showAddress", "receipt_show_address", current.receipt_show_address, input.showAddress],
      ["showPhone", "receipt_show_phone", current.receipt_show_phone, input.showPhone],
    ] as const;
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    const set: Record<string, string | boolean | null> = {};
    for (const [field, column, prev, next] of fields) {
      if (next === undefined || prev === next) continue;
      before[field] = prev;
      after[field] = next;
      set[column] = next;
    }
    const changed = Object.keys(after);
    if (changed.length === 0) return { version: current.receipt_version, changed };
    const updated = await tx
      .updateTable("locations")
      .set((eb) => ({
        ...set,
        receipt_version: eb("receipt_version", "+", 1),
        settings_updated_at: now,
        settings_updated_by: ctx.userId,
      }))
      .where("id", "=", ctx.locationId)
      .where("receipt_version", "=", input.version)
      .returning("receipt_version")
      .executeTakeFirstOrThrow();
    await audit(
      tx,
      ctx,
      "settings.receipt.updated",
      { type: "location", id: ctx.locationId },
      { category: "receipt", fields: changed, before, after },
    );
    return { version: updated.receipt_version, changed };
  });
}
