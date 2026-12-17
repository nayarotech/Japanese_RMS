/**
 * Express application factory (composition root for HTTP). No I/O at import time.
 */
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { parseCookie } from "cookie";
import { sql } from "kysely";
import type { AppDeps } from "./app/deps.js";
import { resolveBrandByHost } from "./modules/branding/index.js";
import { identityRoutes } from "./modules/identity/http/routes.js";
import { requireStaff } from "./modules/identity/http/middleware.js";
import { kitchenRoutes } from "./modules/kitchen/http/routes.js";
import { menuMediaRoutes, menuRoutes } from "./modules/menus/http/routes.js";
import {
  getOnlineHours,
  onlineOrderPublicRoutes,
  onlineOrderStaffRoutes,
  syncOnlineOrderFromKitchen,
} from "./modules/online-orders/index.js";
import { orderRoutes } from "./modules/orders/http/routes.js";
import { paymentRoutes } from "./modules/payments/http/routes.js";
import { platformRoutes } from "./modules/platform-admin/http/routes.js";
import { demoDataRoutes } from "./modules/demo-data/http/routes.js";
import { hardwareRoutes } from "./modules/printing/http/hardware-routes.js";
import { cloudPrintRoutes, printingRoutes } from "./modules/printing/http/routes.js";
import { customerPreviewRoutes, qrOrderingRoutes } from "./modules/qr-ordering/http/routes.js";
import { storefrontMediaRoutes, storefrontRoutes } from "./modules/storefront/http/routes.js";
import { settingsRoutes } from "./modules/restaurants/http/settings-routes.js";
import { reportingRoutes } from "./modules/reporting/http/routes.js";
import { staffRoutes } from "./modules/staff/http/routes.js";
import { tableRoutes } from "./modules/tables/http/routes.js";
import { Errors } from "./shared/errors/app-error.js";
import { errorHandler } from "./shared/middleware/error-handler.js";
import { requestContext } from "./shared/middleware/request-context.js";
import "./shared/http/express-augment.js";

export interface AppState {
  shuttingDown: boolean;
}

const REDIS_PING_TIMEOUT_MS = 1000;

async function databaseHealthy(deps: AppDeps): Promise<boolean> {
  try {
    await sql`SELECT 1`.execute(deps.db);
    return true;
  } catch {
    return false;
  }
}

/** Not connected = down immediately (no waiting on the offline queue); connected = PING within a short timeout. */
async function redisHealthy(deps: AppDeps): Promise<boolean> {
  if (deps.redis.status !== "ready") return false;
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error("redis ping timeout"));
      }, REDIS_PING_TIMEOUT_MS);
    });
    await Promise.race([deps.redis.ping(), timeout]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function createApp(
  deps: AppDeps,
  state: AppState = { shuttingDown: false },
): express.Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", deps.config.TRUST_PROXY_HOPS);
  app.use(helmet());
  app.use(requestContext);
  // Print jobs carry a compressed receipt image: a larger body limit for that one route (parsed once, here).
  app.use("/api/v1/printers", express.json({ limit: "1mb" }));
  app.use(express.json({ limit: "64kb" }));
  app.use((req: Request, _res: Response, next: NextFunction) => {
    req.cookies = parseCookie(req.headers.cookie ?? "");
    next();
  });

  app.get("/health/live", (_req, res) => {
    res.json({ status: "ok" });
  });
  // Readiness = "this replica can serve requests": PostgreSQL (the source of truth) only. Redis is NOT part of it:
  // a Redis outage must not pull every replica out of the load balancer. POS, checkout and kitchen HTTP keep
  // working; rate limits fall back to per-replica memory limiters; real-time hints pause and clients reconcile on
  // reconnect. Redis health is reported by /health/deps for alerting.
  app.get("/health/ready", async (_req, res) => {
    if (state.shuttingDown) {
      res.status(503).json({ status: "draining" });
      return;
    }
    if (await databaseHealthy(deps)) res.json({ status: "ready" });
    else res.status(503).json({ status: "unavailable" });
  });
  // Dependency status for monitoring/alerting (never for load-balancer routing). 503 when any dependency is down.
  app.get("/health/deps", async (_req, res) => {
    const [database, redis] = await Promise.all([databaseHealthy(deps), redisHealthy(deps)]);
    const body = {
      status: database && redis ? "ok" : "degraded",
      database: database ? "ok" : "unavailable",
      redis: redis ? "ok" : "unavailable",
    };
    res.setHeader("Cache-Control", "no-store");
    res.status(database && redis ? 200 : 503).json(body);
  });

  const api = express.Router();
  api.get("/public/brand", async (req, res) => {
    const host = typeof req.query["host"] === "string" ? req.query["host"] : req.hostname;
    res.json(await resolveBrandByHost(deps.db, host.slice(0, 253)));
  });
  api.use(identityRoutes(deps));
  api.use(qrOrderingRoutes(deps));
  api.use(onlineOrderPublicRoutes(deps));
  api.use(storefrontMediaRoutes(deps));
  api.use(menuMediaRoutes(deps));
  // Cloud receipt printers poll here with the secret token from their setup URL (no staff session).
  api.use(cloudPrintRoutes(deps));
  // FORRES platform administration: own host, own cookie, own sessions (404 unless enabled and on an admin host).
  api.use("/platform", platformRoutes(deps));
  // Everything below requires an authenticated staff session (and CSRF on mutations).
  api.use(requireStaff(deps));
  api.use(tableRoutes(deps));
  api.use(customerPreviewRoutes(deps));
  // Online ordering hours feed the admin menu preview (injected: no menus -> online-orders import).
  api.use(menuRoutes(deps, { onlineHours: getOnlineHours }));
  api.use(storefrontRoutes(deps));
  api.use(orderRoutes(deps));
  // Kitchen progress on an online order's ticket drives that order's status (injected: no kitchen -> online-orders import).
  api.use(kitchenRoutes(deps, { afterOnlineTicketChange: syncOnlineOrderFromKitchen }));
  api.use(paymentRoutes(deps));
  api.use(hardwareRoutes(deps));
  api.use(onlineOrderStaffRoutes(deps));
  // Restaurant staff management (owners): invitations, roles, branches, access, reset links.
  api.use(staffRoutes(deps));
  // Restaurant settings (owners change, managers view): restaurant/branch info, hours, tax rates, receipt display.
  api.use(settingsRoutes(deps));
  api.use(demoDataRoutes(deps));
  api.use(printingRoutes(deps));
  api.use(reportingRoutes(deps));

  app.use("/api/v1", api);
  app.use((_req, _res, next) => {
    next(Errors.notFound("route"));
  });
  app.use(errorHandler(deps.logger));
  return app;
}
