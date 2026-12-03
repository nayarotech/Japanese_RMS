/**
 * Restaurant settings API (Phase 3A). Mounted behind `requireStaff` (session, CSRF + Origin on mutations, per-session
 * mutation rate limit). Branch-level endpoints act on the session's branch only: no request carries a branch id.
 * Permissions are checked again in the service (`settings.view` / `settings.manage` / restaurant-wide authority).
 */
import { Router } from "express";
import { z } from "zod";
import type { AppDeps } from "../../../app/deps.js";
import { parse } from "../../../shared/http/validate.js";
import { staff } from "../../identity/http/middleware.js";
import {
  BranchInput,
  HoursInput,
  ReceiptInput,
  RestaurantInput,
  SpecialDayInput,
  SpecialDayUpdate,
  TaxRateInput,
  VersionInput,
  createSpecialDay,
  createTaxRate,
  deleteSpecialDay,
  deleteTaxRate,
  getSettings,
  replaceWeeklyHours,
  updateBranch,
  updateReceipt,
  updateRestaurant,
  updateSpecialDay,
} from "../application/settings.js";

const Id = z.uuid();

export function settingsRoutes(deps: AppDeps): Router {
  const r = Router();

  r.get("/settings", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(await getSettings(deps, staff(req)));
  });
  r.patch("/settings/restaurant", async (req, res) => {
    res.json(await updateRestaurant(deps, staff(req), parse(RestaurantInput, req.body)));
  });
  r.patch("/settings/branch", async (req, res) => {
    res.json(await updateBranch(deps, staff(req), parse(BranchInput, req.body)));
  });
  r.put("/settings/hours", async (req, res) => {
    res.json(await replaceWeeklyHours(deps, staff(req), parse(HoursInput, req.body)));
  });
  r.post("/settings/special-days", async (req, res) => {
    res
      .status(201)
      .json(await createSpecialDay(deps, staff(req), parse(SpecialDayInput, req.body)));
  });
  r.put("/settings/special-days/:id", async (req, res) => {
    res.json(
      await updateSpecialDay(
        deps,
        staff(req),
        parse(Id, req.params["id"]),
        parse(SpecialDayUpdate, req.body),
      ),
    );
  });
  r.delete("/settings/special-days/:id", async (req, res) => {
    await deleteSpecialDay(
      deps,
      staff(req),
      parse(Id, req.params["id"]),
      parse(VersionInput, req.body),
    );
    res.status(204).end();
  });
  r.post("/settings/tax-rates", async (req, res) => {
    res.status(201).json(await createTaxRate(deps, staff(req), parse(TaxRateInput, req.body)));
  });
  r.delete("/settings/tax-rates/:id", async (req, res) => {
    await deleteTaxRate(deps, staff(req), parse(Id, req.params["id"]));
    res.status(204).end();
  });
  r.patch("/settings/receipt", async (req, res) => {
    res.json(await updateReceipt(deps, staff(req), parse(ReceiptInput, req.body)));
  });

  return r;
}
