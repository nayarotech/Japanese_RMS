import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Router } from "express";
import { z } from "zod";
import type { AppDeps } from "../../../app/deps.js";
import { withTenantTransaction } from "../../../infrastructure/database/db.js";
import { appendOutbox } from "../../../infrastructure/events/outbox.js";
import { Errors } from "../../../shared/errors/app-error.js";
import { parse } from "../../../shared/http/validate.js";
import { requirePermission } from "../../authorization/index.js";
import { staff } from "../../identity/http/middleware.js";
import { createProcessingGate, setMenuItemImage } from "../../menus/images/index.js";
import { missingDemoPhotos, resetBranchMenu, seedDemoData } from "../index.js";

/** apps/api/assets/demo-photos, found by walking up from this file (works from src/ and from a build). */
function photoDir(): string | null {
  let dir = new URL(".", import.meta.url);
  for (let i = 0; i < 8; i++) {
    const candidate = new URL("assets/demo-photos/", dir);
    if (existsSync(fileURLToPath(candidate))) return fileURLToPath(candidate);
    dir = new URL("../", dir);
  }
  return null;
}

/**
 * POST /settings/demo-data (not in production)
 * - mode "add" (default): adds the demo menu, options, plans and tables next to what the branch has; pressed again,
 *   only completes missing demo photos.
 * - mode "fresh": clears the branch's menu first (see resetBranchMenu; history is archived, never lost), then seeds.
 */
export function demoDataRoutes(deps: AppDeps): Router {
  const r = Router();
  const gate = createProcessingGate({ concurrency: 2, maxQueue: 64 });
  r.post("/settings/demo-data", async (req, res) => {
    const ctx = staff(req);
    /** After commit; a photo that fails leaves that dish with its placeholder (the menu is already saved). */
    const attachPhotos = async (list: { itemId: string; photo: string }[]) => {
      const dir = photoDir();
      if (!dir) return 0;
      let added = 0;
      for (const p of list) {
        try {
          const bytes = await readFile(`${dir}${p.photo}.jpg`);
          await setMenuItemImage(deps, ctx, p.itemId, bytes, gate);
          added++;
        } catch (err) {
          deps.logger.warn({ err, photo: p.photo }, "demo photo could not be attached");
        }
      }
      return added;
    };
    requirePermission(ctx, "settings.manage");
    requirePermission(ctx, "menu.manage");
    const { mode } = parse(
      z.strictObject({ mode: z.enum(["add", "fresh"]).default("add") }),
      req.body ?? {},
    );
    if (deps.config.APP_ENV === "production") throw Errors.forbidden();
    const present = await withTenantTransaction(deps.db, ctx, (tx) =>
      tx
        .selectFrom("menu_items")
        .select("id")
        .where("location_id", "=", ctx.locationId)
        .where("code", "like", "DEMO-%")
        .limit(1)
        .executeTakeFirst(),
    );
    if (present && mode === "add") {
      // Already seeded: only complete missing photos (never a second copy of the menu).
      const missing = await withTenantTransaction(deps.db, ctx, (tx) =>
        missingDemoPhotos(tx, ctx.locationId),
      );
      const added = await attachPhotos(missing);
      res.status(200).json({ alreadyPresent: true, photos: added });
      return;
    }
    const { photos, ...result } = await withTenantTransaction(deps.db, ctx, async (tx) => {
      const reset = mode === "fresh" ? await resetBranchMenu(tx, ctx) : null;
      const out = { ...(await seedDemoData(tx, ctx)), reset };
      // Open POS screens and guest phones refetch the menu.
      await appendOutbox(tx, ctx.tenantId, ctx.locationId, {
        type: "menu.availability.changed",
        payload: { menuId: null, change: "updated" },
      });
      return out;
    });
    res.status(201).json({ ...result, photos: await attachPhotos(photos) });
  });
  return r;
}
