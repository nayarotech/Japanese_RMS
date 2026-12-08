/**
 * qr-ordering: the public, customer-facing dine-in flow (scan -> menu -> join -> order -> status).
 * Exposes only public data. Never staff, financial-report or other-table data.
 */
import { type AppDeps, serverNow } from "../../app/deps.js";
import { withTenantTransaction } from "../../infrastructure/database/db.js";
import { withIdempotency } from "../../infrastructure/database/idempotency.js";
import { Errors } from "../../shared/errors/app-error.js";
import type { GuestContext } from "../../shared/types/access-context.js";
import { recordAudit } from "../audit/index.js";
import { getTenantBrand } from "../branding/index.js";
import { hasFeature, requireFeature } from "../entitlements/index.js";
import { getAvailableMenu, getMenu, listPlans, toPublicMenuItem } from "../menus/index.js";
import type { StaffContext } from "../../shared/types/access-context.js";
import { appendOutbox } from "../../infrastructure/events/outbox.js";
import {
  type OrderLineInput,
  type SessionPlanView,
  getBill,
  getSessionPlan,
  listSessionOrders,
  placeOrder,
} from "../orders/index.js";
import { getLocationSettings } from "../restaurants/index.js";
import { getStorefrontProfile } from "../storefront/index.js";
import { assertTenantActive, isTenantActive } from "../tenants/index.js";
import {
  findActiveSessionForTable,
  getTableName,
  resolveQrToken,
  openSessionFromQr,
} from "../tables/index.js";
import { createGuestSession } from "./sessions.js";

export { authenticateGuest, revokeGuestSessionsForTableSession } from "./sessions.js";

export async function getPublicTable(deps: AppDeps, token: string, guest: GuestContext | null) {
  const ref = await resolveQrToken(deps.db, token);
  if (!ref) throw Errors.notFound("table");
  return withTenantTransaction(deps.db, { tenantId: ref.tenantId }, async (tx) => {
    const [location, brand, tableName, active, entitled, profile, tenantActive] = await Promise.all(
      [
        getLocationSettings(tx, ref.locationId),
        getTenantBrand(tx, ref.tenantId),
        getTableName(tx, ref.tableId),
        findActiveSessionForTable(tx, ref.tableId),
        hasFeature(tx, ref.locationId, "table_qr_ordering"),
        getStorefrontProfile(tx, ref.locationId, deps.storage),
        isTenantActive(tx, ref.tenantId),
      ],
    );
    // Only menus available NOW (server clock, branch time zone): a guest cannot unlock dinner at lunchtime.
    const { categories: menu, availability } = await getAvailableMenu(tx, ref.locationId, {
      time: { context: "DINE_IN_QR", serviceTime: serverNow(deps) },
      storage: deps.storage,
    });
    const joined = guest !== null && active !== null && guest.tableSessionId === active.id;
    const now = serverNow(deps);
    // A running 食べ放題 / 飲み放題 plan replaces the menu: only its items, at ¥0 (option surcharges included).
    const plan = active ? await getSessionPlan(tx, active.id, now) : null;
    const inPlan = plan ? new Set(plan.itemIds) : null;
    const categories = menu
      .map((c) => ({
        id: c.id,
        name: c.name,
        items: c.items
          .filter((i) => !inPlan || inPlan.has(i.id))
          .map((i) => (inPlan ? planPriced(toPublicMenuItem(i)) : toPublicMenuItem(i))),
      }))
      .filter((c) => !inPlan || c.items.length > 0);
    return {
      brand,
      location: { name: location.name },
      // Restaurant presentation only (name, logo, accent, announcement); no contact data is needed at the table.
      profile: {
        displayName: profile.displayName,
        logo: profile.logo,
        accentColor: profile.accentColor,
        announcement: profile.announcement,
      },
      table: { name: tableName },
      // A suspended restaurant shows its menu but takes no QR orders.
      orderingEnabled: tenantActive && entitled && location.qrOrderingEnabled,
      sessionState: active ? active.status : "none",
      joined,
      availability,
      plan: plan ? publicPlan(plan) : null,
      serverTime: now.toISOString(),
      menu: categories,
    };
  });
}

/**
 * Admin live preview of the table-QR screen: the exact public read model (same filters, prices and plan rules) at a
 * chosen moment, optionally with hidden items (flagged) or a plan running. Staff only; it never creates sessions or
 * orders, and the page that renders it refuses to send anything.
 */
export async function getCustomerPreview(
  deps: AppDeps,
  ctx: StaffContext,
  opts: { at: Date | null; includeHidden: boolean; planId: string | null },
) {
  return withTenantTransaction(deps.db, ctx, async (tx) => {
    const [location, brand, profile] = await Promise.all([
      getLocationSettings(tx, ctx.locationId),
      getTenantBrand(tx, ctx.tenantId),
      getStorefrontProfile(tx, ctx.locationId, deps.storage),
    ]);
    const now = opts.at ?? serverNow(deps);
    const { categories: menu, availability } = await getAvailableMenu(tx, ctx.locationId, {
      time: { context: "DINE_IN_QR", serviceTime: now },
      storage: deps.storage,
      // A simulated time has no "next change" to refetch at.
      withTransitions: opts.at === null,
    });
    type PreviewItem = ReturnType<typeof toPublicMenuItem> & { isHidden?: true };
    const categories: { id: string; name: (typeof menu)[number]["name"]; items: PreviewItem[] }[] =
      menu.map((c) => ({ id: c.id, name: c.name, items: c.items.map(toPublicMenuItem) }));
    if (opts.includeHidden) {
      // Hidden items (and items of hidden categories) at their normal price, flagged for the preview only.
      const all = await getMenu(tx, ctx.locationId, { publicView: false, storage: deps.storage });
      for (const c of all) {
        const hidden = c.items.filter((i) => !i.isActive || !c.isActive);
        if (hidden.length === 0) continue;
        let target = categories.find((x) => x.id === c.id);
        if (!target) {
          target = { id: c.id, name: c.name, items: [] };
          categories.push(target);
        }
        target.items.push(
          ...hidden.map((i) => ({ ...toPublicMenuItem(i), isHidden: true as const })),
        );
      }
    }
    let plan: ReturnType<typeof publicPlan> | null = null;
    let shown = categories;
    if (opts.planId) {
      const p = (await listPlans(tx, ctx.locationId)).find((x) => x.id === opts.planId);
      if (!p) throw Errors.notFound("plan");
      const started = serverNow(deps);
      const endsAt = new Date(started.getTime() + p.durationMinutes * 60_000);
      plan = {
        name: p.name,
        startedAt: started,
        lastOrderAt: new Date(endsAt.getTime() - p.lastOrderMinutes * 60_000),
        endsAt,
        phase: "running",
      };
      const inPlan = new Set(p.itemIds);
      shown = categories
        .map((c) => ({ ...c, items: c.items.filter((i) => inPlan.has(i.id)).map(planPriced) }))
        .filter((c) => c.items.length > 0);
    }
    return {
      preview: true as const,
      brand,
      location: { name: location.name },
      profile: {
        displayName: profile.displayName,
        logo: profile.logo,
        accentColor: profile.accentColor,
        announcement: profile.announcement,
      },
      table: { name: "A-1" },
      orderingEnabled: true,
      sessionState: "open" as const,
      joined: true,
      availability,
      plan,
      serverTime: now.toISOString(),
      menu: shown,
    };
  });
}

/** What a guest may know about the table's plan: no price, persons or internal ids. */
function publicPlan(p: SessionPlanView) {
  return {
    name: p.name,
    startedAt: p.startedAt,
    lastOrderAt: p.lastOrderAt,
    endsAt: p.endsAt,
    phase: p.phase,
  };
}

function planPriced<
  T extends { priceYen: number; optionGroups: { options: { priceDeltaYen: number }[] }[] },
>(item: T): T {
  return {
    ...item,
    priceYen: 0,
    optionGroups: item.optionGroups.map((g) => ({
      ...g,
      options: g.options.map((o) => ({ ...o, priceDeltaYen: 0 })),
    })),
  };
}

/**
 * 呼び出し: a guest at the table asks for staff. Idempotent while unanswered (the original call time is kept, so the
 * floor shows how long they have waited); staff acknowledge with POST /sessions/:id/staff-call/ack.
 */
export async function callStaff(deps: AppDeps, guest: GuestContext) {
  return withTenantTransaction(deps.db, guest, async (tx) => {
    const s = await tx
      .selectFrom("table_sessions as s")
      .innerJoin("restaurant_tables as t", "t.id", "s.table_id")
      .select(["s.id", "s.table_id", "s.status", "s.staff_called_at", "t.name"])
      .where("s.id", "=", guest.tableSessionId)
      .forUpdate("s")
      .executeTakeFirstOrThrow();
    if (s.status === "closed") throw Errors.conflict("session_closed", "This table is closed.");
    if (s.staff_called_at) return { calledAt: s.staff_called_at };
    const now = serverNow(deps);
    await tx
      .updateTable("table_sessions")
      .set({ staff_called_at: now })
      .where("id", "=", s.id)
      .execute();
    await appendOutbox(tx, guest.tenantId, guest.locationId, {
      type: "table.staff_called",
      payload: { tableSessionId: s.id, tableId: s.table_id, tableName: s.name },
    });
    return { calledAt: now };
  });
}

/**
 * Scan-to-order: scanning a table's QR gives a guest credential bound to THAT table's current dining
 * session, opening one if the table is free (no code, no staff step; ADR-0008). Ends at checkout.
 */
export async function joinTable(
  deps: AppDeps,
  token: string,
  meta: { ip: string | null; requestId: string },
) {
  const ref = await resolveQrToken(deps.db, token);
  if (!ref) throw Errors.notFound("table");
  return withTenantTransaction(deps.db, { tenantId: ref.tenantId }, async (tx) => {
    await assertTenantActive(tx, ref.tenantId);
    await requireFeature(tx, ref.locationId, "table_qr_ordering");
    const location = await getLocationSettings(tx, ref.locationId);
    if (!location.qrOrderingEnabled) throw Errors.forbidden();
    // Whoever sits at this table may order: join its current session, or open one on first scan.
    const current = await findActiveSessionForTable(tx, ref.tableId);
    if (current?.status === "bill_requested") {
      throw Errors.conflict(
        "session_checkout_in_progress",
        "The bill has been requested for this table.",
      );
    }
    const session = current ?? (await openSessionFromQr(tx, ref));
    const guest = await createGuestSession(tx, {
      tenantId: ref.tenantId,
      locationId: ref.locationId,
      tableSessionId: session.id,
      ip: meta.ip,
    });
    await recordAudit(
      tx,
      {
        kind: "guest",
        guestSessionId: guest.guestSessionId,
        tenantId: ref.tenantId,
        locationId: ref.locationId,
        tableSessionId: session.id,
        ...meta,
      },
      { action: "guest.joined", targetType: "table_session", targetId: session.id },
    );
    return guest;
  });
}

export async function getGuestSessionView(deps: AppDeps, guest: GuestContext) {
  return withTenantTransaction(deps.db, guest, async (tx) => {
    const s = await tx
      .selectFrom("table_sessions as s")
      .innerJoin("restaurant_tables as t", "t.id", "s.table_id")
      .select(["s.status", "s.staff_called_at", "t.name"])
      .where("s.id", "=", guest.tableSessionId)
      .executeTakeFirstOrThrow();
    const now = serverNow(deps);
    const [orders, bill, plan] = await Promise.all([
      listSessionOrders(tx, guest.tableSessionId),
      getBill(tx, guest.locationId, guest.tableSessionId),
      getSessionPlan(tx, guest.tableSessionId, now),
    ]);
    return {
      table: { name: s.name },
      sessionStatus: s.status,
      staffCalledAt: s.staff_called_at,
      plan: plan ? publicPlan(plan) : null,
      serverTime: now.toISOString(),
      // Running bill of THIS dining session only (the guest credential is bound to it). Paid at the register.
      bill: {
        subtotalYen: bill.subtotalYen,
        taxBreakdown: bill.taxBreakdown,
        taxTotalYen: bill.taxTotalYen,
        totalYen: bill.totalYen,
        pricesIncludeTax: bill.pricesIncludeTax,
      },
      orders: orders.map((o) => ({
        id: o.id,
        orderNo: o.orderNo,
        source: o.source,
        createdAt: o.createdAt,
        items: o.items
          .filter((i) => i.status === "active")
          .map((i) => ({
            id: i.id,
            lineKind: i.lineKind,
            nameJa: i.nameJa,
            nameEn: i.nameEn,
            quantity: i.quantity,
            note: i.note,
            unitPriceYen: i.unitPriceYen,
            basePriceYen: i.basePriceYen,
            lineTotalYen: i.lineTotalYen,
            options: i.options.map((o) => ({
              groupNameJa: o.groupNameJa,
              groupNameEn: o.groupNameEn,
              nameJa: o.nameJa,
              nameEn: o.nameEn,
              priceDeltaYen: o.priceDeltaYen,
            })),
            kitchenStatus: i.kitchenStatus,
          })),
      })),
    };
  });
}

export async function placeGuestOrder(
  deps: AppDeps,
  guest: GuestContext,
  idempotencyKey: string,
  items: OrderLineInput[],
) {
  return withTenantTransaction(deps.db, guest, async (tx) => {
    await requireFeature(tx, guest.locationId, "table_qr_ordering");
    const location = await getLocationSettings(tx, guest.locationId);
    if (!location.qrOrderingEnabled) throw Errors.forbidden();
    return withIdempotency(
      tx,
      {
        tenantId: guest.tenantId,
        scope: `guest-order:${guest.guestSessionId}`,
        key: idempotencyKey,
        request: items,
      },
      async () => ({
        status: 201,
        body: await placeOrder(tx, guest, guest.tableSessionId, items, serverNow(deps)),
      }),
    );
  });
}
