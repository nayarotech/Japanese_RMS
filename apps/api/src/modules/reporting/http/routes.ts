/**
 * Sales & business-day close API (Phase 3B.1). Mounted behind `requireStaff` (session, CSRF + Origin on mutations,
 * per-session mutation rate limit). Always the session's branch: no request carries a branch id. Permissions are
 * checked again in the service.
 *
 * Not entitlement-gated, like receipts: a restaurant's own sales records and its day close stay available during a
 * suspension (wind-down).
 */
import { Router } from "express";
import { z } from "zod";
import type { AppDeps } from "../../../app/deps.js";
import { parseIdempotencyKey } from "../../../infrastructure/database/idempotency.js";
import { parse } from "../../../shared/http/validate.js";
import { staff } from "../../identity/http/middleware.js";
import {
  BusinessDateParam,
  CloseInput,
  OpeningFloatInput,
  ReopenInput,
  closeBusinessDay,
  getDailySales,
  reopenBusinessDay,
  setOpeningFloat,
} from "../application/business-days.js";

const DailyQuery = z.strictObject({ date: BusinessDateParam.optional() });

export function reportingRoutes(deps: AppDeps): Router {
  const r = Router();

  r.get("/sales/daily", async (req, res) => {
    const query = parse(DailyQuery, req.query);
    res.setHeader("Cache-Control", "no-store");
    res.json(await getDailySales(deps, staff(req), query.date));
  });

  r.put("/business-days/:date/opening-float", async (req, res) => {
    const date = parse(BusinessDateParam, req.params["date"]);
    res.json(await setOpeningFloat(deps, staff(req), date, parse(OpeningFloatInput, req.body)));
  });

  r.post("/business-days/:date/close", async (req, res) => {
    const date = parse(BusinessDateParam, req.params["date"]);
    const key = parseIdempotencyKey(req.header("idempotency-key"));
    const result = await closeBusinessDay(deps, staff(req), date, parse(CloseInput, req.body), key);
    if (result.replayed) res.setHeader("Idempotent-Replayed", "true");
    res.status(result.status).json(result.body);
  });

  r.post("/business-days/:date/reopen", async (req, res) => {
    const date = parse(BusinessDateParam, req.params["date"]);
    res.json(await reopenBusinessDay(deps, staff(req), date, parse(ReopenInput, req.body)));
  });

  return r;
}
