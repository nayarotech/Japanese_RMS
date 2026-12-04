import express, { type NextFunction, type Request, type Response, Router } from "express";
import { z } from "zod";
import { type AppDeps, serverNow } from "../../../app/deps.js";
import { type Tx, withTenantTransaction } from "../../../infrastructure/database/db.js";
import { parse } from "../../../shared/http/validate.js";
import { localParts, zonedToUtc } from "../../../shared/time/zoned.js";
import { recordAudit } from "../../audit/index.js";
import { requirePermission } from "../../authorization/index.js";
import { hasFeature, requireFeature } from "../../entitlements/index.js";
import { staff } from "../../identity/http/middleware.js";
import { ensureTaxRate, getLocationSettings, listTaxRates } from "../../restaurants/index.js";
import {
  AVAILABILITY_MODES,
  MAX_ITEMS_PER_MENU,
  MENU_TYPES,
  type OperatingWindow,
  assignNewItem,
  createCategory,
  createMenu,
  createMenuItem,
  deleteMenu,
  getAvailableMenu,
  getMenu,
  listMenus,
  resolveAvailableMenus,
  setItemAvailability,
  toAvailabilityView,
  updateMenu,
  updateMenuItem,
} from "../index.js";
import { Errors } from "../../../shared/errors/app-error.js";
import {
  ACCEPTED_IMAGE_TYPES,
  IMAGE_CACHE_CONTROL,
  createProcessingGate,
  imageErrors,
  loadServableImage,
  removeMenuItemImage,
  setMenuItemImage,
} from "../images/index.js";

const Id = z.uuid();
const ItemBody = z.strictObject({
  categoryId: z.uuid(),
  code: z.string().trim().max(20).nullish(),
  priceYen: z.int().min(0).max(10_000_000),
  taxRateId: z.uuid(),
  takeoutTaxRateId: z.uuid().nullish(),
  nameJa: z.string().trim().min(1).max(80),
  nameEn: z.string().trim().min(1).max(80).nullish(),
  descriptionJa: z.string().trim().max(300).nullish(),
  descriptionEn: z.string().trim().max(300).nullish(),
  sortOrder: z.int().min(0).max(100_000).optional(),
});

const StartTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const EndTime = z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/);
const MenuBody = z.strictObject({
  nameJa: z.string().trim().min(1).max(60),
  nameEn: z.string().trim().max(60).nullish(),
  descriptionJa: z.string().trim().max(300).nullish(),
  descriptionEn: z.string().trim().max(300).nullish(),
  menuType: z.enum(MENU_TYPES),
  availabilityMode: z.enum(AVAILABILITY_MODES),
  isActive: z.boolean(),
  displayOrder: z.int().min(0).max(10_000),
  schedules: z
    .array(
      z.strictObject({
        dayOfWeek: z.int().min(0).max(6),
        startTime: StartTime,
        endTime: EndTime,
        isActive: z.boolean().default(true),
      }),
    )
    .max(42),
  itemIds: z.array(z.uuid()).max(MAX_ITEMS_PER_MENU),
  /** Price of an item on THIS menu (e.g. breakfast dish at lunch). Missing or null = the item's normal price. */
  itemPrices: z.record(z.uuid(), z.int().min(0).max(10_000_000).nullable()).optional(),
});

export interface MenuRouteHooks {
  /**
   * The branch's online ordering hours (owned by online-orders; injected to avoid a module cycle). Used only by the
   * admin preview to show what online customers would see.
   */
  onlineHours?: (tx: Tx, locationId: string) => Promise<OperatingWindow[]>;
}

export function menuRoutes(deps: AppDeps, hooks: MenuRouteHooks = {}): Router {
  const r = Router();

  r.get("/menu", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "menu.view");
    const data = await withTenantTransaction(deps.db, ctx, async (tx) => ({
      categories: await getMenu(tx, ctx.locationId, { publicView: false, storage: deps.storage }),
      taxRates: await listTaxRates(tx, ctx.locationId),
    }));
    res.json(data);
  });

  // Find-or-create a tax rate by value (basis points: 1000 = 10%), for manually entered percentages.
  r.post("/menu/tax-rates", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "menu.manage");
    const { rateBp } = parse(z.strictObject({ rateBp: z.int().min(0).max(10_000) }), req.body);
    const rate = await withTenantTransaction(deps.db, ctx, async (tx) => {
      await requireFeature(tx, ctx.locationId, "dine_in_pos");
      const r = await ensureTaxRate(tx, ctx.tenantId, ctx.locationId, rateBp);
      if (r.created) {
        await recordAudit(tx, ctx, {
          action: "menu.tax_rate.created",
          targetType: "tax_rate",
          targetId: r.id,
          metadata: { rateBp },
        });
      }
      return r;
    });
    res
      .status(rate.created ? 201 : 200)
      .json({ id: rate.id, code: rate.code, rateBp: rate.rateBp });
  });

  r.patch("/menu/items/:id/availability", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "menu.manage");
    const id = parse(Id, req.params["id"]);
    const { isAvailable } = parse(z.strictObject({ isAvailable: z.boolean() }), req.body);
    await withTenantTransaction(deps.db, ctx, async (tx) => {
      await requireFeature(tx, ctx.locationId, "dine_in_pos");
      await setItemAvailability(tx, ctx.locationId, id, isAvailable);
      await recordAudit(tx, ctx, {
        action: "menu.item.availability_changed",
        targetType: "menu_item",
        targetId: id,
        metadata: { isAvailable },
      });
    });
    res.status(204).end();
  });

  r.post("/menu/categories", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "menu.manage");
    const body = parse(
      z.strictObject({
        nameJa: z.string().trim().min(1).max(60),
        nameEn: z.string().trim().min(1).max(60).nullish(),
        sortOrder: z.int().min(0).optional(),
      }),
      req.body,
    );
    const id = await withTenantTransaction(deps.db, ctx, async (tx) => {
      await requireFeature(tx, ctx.locationId, "dine_in_pos");
      const categoryId = await createCategory(tx, ctx.tenantId, ctx.locationId, body);
      await recordAudit(tx, ctx, {
        action: "menu.category.created",
        targetType: "menu_category",
        targetId: categoryId,
      });
      return categoryId;
    });
    res.status(201).json({ id });
  });

  r.post("/menu/items", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "menu.manage");
    // `menuIds`: the menus (Lunch, Dinner, …) the new item joins. Omitted = every active all-day style menu.
    const { menuIds, ...body } = parse(
      ItemBody.extend({ menuIds: z.array(z.uuid()).max(30).optional() }),
      req.body,
    );
    const id = await withTenantTransaction(deps.db, ctx, async (tx) => {
      await requireFeature(tx, ctx.locationId, "dine_in_pos");
      const itemId = await createMenuItem(tx, ctx.tenantId, ctx.locationId, body);
      const menus = await assignNewItem(tx, ctx, itemId, menuIds);
      await recordAudit(tx, ctx, {
        action: "menu.item.created",
        targetType: "menu_item",
        targetId: itemId,
        metadata: { priceYen: body.priceYen, menuIds: menus },
      });
      return itemId;
    });
    res.status(201).json({ id });
  });

  r.put("/menu/items/:id", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "menu.manage");
    const id = parse(Id, req.params["id"]);
    const body = parse(
      ItemBody.extend({ version: z.int().min(1), isActive: z.boolean().optional() }),
      req.body,
    );
    await withTenantTransaction(deps.db, ctx, async (tx) => {
      await requireFeature(tx, ctx.locationId, "dine_in_pos");
      await updateMenuItem(tx, ctx.tenantId, ctx.locationId, id, body.version, body);
      await recordAudit(tx, ctx, {
        action: "menu.item.updated",
        targetType: "menu_item",
        targetId: id,
        metadata: { priceYen: body.priceYen },
      });
    });
    res.status(204).end();
  });

  // ---------------------------------------------------------------- named menus & schedules (Restaurant Admin)

  r.get("/menus", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "menu.view");
    res.json(await withTenantTransaction(deps.db, ctx, (tx) => listMenus(tx, ctx.locationId)));
  });

  r.post("/menus", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "menu.manage");
    const body = parse(MenuBody, req.body);
    const id = await withTenantTransaction(deps.db, ctx, async (tx) => {
      await requireFeature(tx, ctx.locationId, "dine_in_pos");
      return createMenu(tx, ctx, body);
    });
    res.status(201).json({ id });
  });

  r.put("/menus/:id", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "menu.manage");
    const id = parse(Id, req.params["id"]);
    const { version, ...body } = parse(MenuBody.extend({ version: z.int().min(1) }), req.body);
    const next = await withTenantTransaction(deps.db, ctx, async (tx) => {
      await requireFeature(tx, ctx.locationId, "dine_in_pos");
      return updateMenu(tx, ctx, id, version, body);
    });
    res.json({ id, version: next });
  });

  r.delete("/menus/:id", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "menu.manage");
    const id = parse(Id, req.params["id"]);
    const { version } = parse(z.strictObject({ version: z.int().min(1) }), req.body);
    await withTenantTransaction(deps.db, ctx, async (tx) => {
      await requireFeature(tx, ctx.locationId, "dine_in_pos");
      await deleteMenu(tx, ctx, id, version);
    });
    res.status(204).end();
  });

  /**
   * Admin PREVIEW: which menus would be available at a chosen local day and time. Read-only and clearly separate
   * from live availability: it never changes what can be ordered (orders are always checked at the server's time).
   */
  r.get("/menus/preview", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "menu.manage");
    const q = parse(
      z.strictObject({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        time: StartTime,
      }),
      req.query,
    );
    res.setHeader("Cache-Control", "no-store");
    res.json(
      await withTenantTransaction(deps.db, ctx, async (tx) => {
        const location = await getLocationSettings(tx, ctx.locationId);
        const [y, m, d] = q.date.split("-").map(Number) as [number, number, number];
        const [hh, mm] = q.time.split(":").map(Number) as [number, number];
        const at = zonedToUtc(y, m, d, hh * 60 + mm, location.timeZone);
        // Reject impossible dates (2026-02-31 would silently roll over).
        const back = localParts(at, location.timeZone);
        if (back.year !== y || back.month !== m || back.day !== d)
          throw Errors.validation({ date: "invalid date" });
        const dineIn = await resolveAvailableMenus(tx, ctx.locationId, {
          context: "STAFF_POS",
          serviceTime: at,
        });
        const online =
          hooks.onlineHours && (await hasFeature(tx, ctx.locationId, "online_ordering"))
            ? await resolveAvailableMenus(tx, ctx.locationId, {
                context: "ONLINE_PICKUP",
                serviceTime: at,
                onlineHours: await hooks.onlineHours(tx, ctx.locationId),
              })
            : null;
        return {
          preview: true,
          at: at.toISOString(),
          timeZone: location.timeZone,
          dineIn: toAvailabilityView(dineIn),
          online: online ? toAvailabilityView(online) : null,
        };
      }),
    );
  });

  /**
   * POS: the menu staff can order from RIGHT NOW (server clock, branch time zone). Same rules the order submission
   * enforces, so staff cannot accidentally send an item outside its menu's hours.
   */
  r.get("/menu/orderable", async (req, res) => {
    const ctx = staff(req);
    requirePermission(ctx, "menu.view");
    res.setHeader("Cache-Control", "no-store");
    res.json(
      await withTenantTransaction(deps.db, ctx, async (tx) => {
        const { categories, availability } = await getAvailableMenu(tx, ctx.locationId, {
          time: { context: "STAFF_POS", serviceTime: serverNow(deps) },
          storage: deps.storage,
        });
        return { categories, availability };
      }),
    );
  });

  // ---------------------------------------------------------------- photos (one primary photo per item)
  // At most 2 photos are re-encoded at once per API process (8 more may wait), so uploads cannot starve ordering.
  const imageGate = createProcessingGate({ concurrency: 2, maxQueue: 8 });
  const maxBytes = deps.config.MENU_IMAGE_MAX_BYTES;
  const rawImage = express.raw({ type: [...ACCEPTED_IMAGE_TYPES], limit: maxBytes });

  /** Authorise BEFORE the body is read, so unauthorised or rate-limited clients cannot make us buffer 5 MB. */
  const authorizeImageChange = async (req: Request, _res: Response, next: NextFunction) => {
    const ctx = staff(req);
    requirePermission(ctx, "menu.manage");
    await deps.limits.menuImageUploadPerSession(ctx.sessionId);
    // Same entitlement as every other menu write, checked before the upload body is read.
    await withTenantTransaction(deps.db, ctx, (tx) =>
      requireFeature(tx, ctx.locationId, "dine_in_pos"),
    );
    next();
  };
  const readImageBody = (req: Request, res: Response, next: NextFunction) => {
    rawImage(req, res, (err?: unknown) => {
      if ((err as { type?: string } | undefined)?.type === "entity.too.large") {
        next(imageErrors.tooLarge(maxBytes));
        return;
      }
      next(err);
    });
  };

  // Body: the raw image bytes with Content-Type image/jpeg, image/png or image/webp (no multipart, no file name).
  r.put("/menu/items/:id/image", authorizeImageChange, readImageBody, async (req, res) => {
    const ctx = staff(req);
    const id = parse(Id, req.params["id"]);
    if (!Buffer.isBuffer(req.body)) throw imageErrors.unsupported();
    const result = await setMenuItemImage(deps, ctx, id, req.body, imageGate);
    res.status(result.replaced ? 200 : 201).json({ image: result.image });
  });

  r.delete("/menu/items/:id/image", authorizeImageChange, async (req, res) => {
    const ctx = staff(req);
    const id = parse(Id, req.params["id"]);
    await removeMenuItemImage(deps, ctx, id);
    res.status(204).end();
  });

  return r;
}

/**
 * Public, read-only delivery of menu photos when no CDN/public bucket URL is configured. Serves ONLY objects that are
 * the active photo of a menu item (checked against the database under that tenant's RLS context); never lists,
 * never writes, never exposes bucket names or credentials.
 */
export function menuMediaRoutes(deps: AppDeps): Router {
  const r = Router();
  r.get("/public/media/*key", async (req, res) => {
    await deps.limits.mediaReadPerIp(req.ip ?? "unknown");
    const raw = (req.params as { key?: string | string[] }).key;
    const key = Array.isArray(raw) ? raw.join("/") : (raw ?? "");
    const obj = await loadServableImage(deps, key);
    if (!obj) {
      res.setHeader("Cache-Control", "no-store");
      throw Errors.notFound("image");
    }
    res.setHeader("Content-Type", obj.contentType);
    res.setHeader("Cache-Control", IMAGE_CACHE_CONTROL);
    // Images may be embedded by the web app's own pages only (same origin, or the CDN in front of it).
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.send(obj.body);
  });
  return r;
}
