/**
 * /api/v1/platform/*: FORRES platform administration API.
 *
 * - Exists only when PLATFORM_ADMIN_ENABLED and only on PLATFORM_ADMIN_HOSTS (any other Host: 404, as if absent).
 * - Own cookie (`__Host-rp_psid`, SameSite=Strict, host-only), own session table: a restaurant staff cookie is never
 *   read here and a platform cookie is never read by restaurant routes.
 * - Every mutation: Origin must be a PLATFORM_ADMIN_ORIGINS entry, X-CSRF-Token bound to the platform session,
 *   per-session rate limit. Every route checks a PERMISSION (never a role name); denials are audited.
 * - Pending (password-only) sessions can only complete MFA or log out.
 */
import { type NextFunction, type Request, type Response, Router } from "express";
import { z } from "zod";
import type { AppDeps } from "../../../app/deps.js";
import { parseIdempotencyKey } from "../../../infrastructure/database/idempotency.js";
import { cookieNames, platformCookieOptions } from "../../../infrastructure/security/cookies.js";
import { csrfTokenFor, safeEqual } from "../../../infrastructure/security/tokens.js";
import { AppError, Errors } from "../../../shared/errors/app-error.js";
import { parse } from "../../../shared/http/validate.js";
import type { PlatformContext } from "../../../shared/types/access-context.js";
import { recordPlatformAudit } from "../application/audit.js";
import {
  PENDING_SESSION_MINUTES,
  authenticatePlatform,
  beginOperatorSetup,
  platformServices,
  completeOperatorSetup,
  platformLogout,
  platformPasswordLogin,
  reauthValidUntil,
  reauthenticatePlatform,
  verifyPlatformMfa,
} from "../application/auth.js";
import { issueOwnerInvitation, revokeInvitation } from "../application/invitations.js";
import {
  ReactivateInput,
  SuspendInput,
  issueOwnerPasswordResetLink,
  reactivateRestaurant,
  suspendRestaurant,
} from "../application/lifecycle.js";
import {
  AddBranchInput,
  ChangeSubscriptionInput,
  PROVISIONABLE_PLAN_CODES,
  ProvisionRestaurantInput,
  addBranch,
  changeSubscription,
  provisionRestaurant,
} from "../application/provisioning.js";
import {
  AccountAccessInput,
  RestaurantProfileInput,
  SubscriptionStatusInput,
  reactivateSubscription,
  setOwnerAccess,
  suspendSubscription,
  updateRestaurantProfile,
} from "../application/operations.js";
import {
  INVITATION_STATUSES,
  RESTAURANT_SORTS,
  getDashboard,
  getRestaurant,
  listBrands,
  listInvitations,
  listPlans,
  listPlatformAudit,
  listRestaurants,
} from "../application/queries.js";
import type { PlatformPermission } from "../domain/permissions.js";

const Id = z.uuid();
const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const Token = z.string().min(1).max(200);
const Code = z
  .string()
  .trim()
  .regex(/^\d{6}$/);

export function platformCsrfToken(secret: string, sessionId: string): string {
  return csrfTokenFor(secret, `platform:${sessionId}`);
}

function meta(req: Request) {
  return {
    ip: req.ip ?? null,
    userAgent: req.header("user-agent") ?? null,
    requestId: req.requestId,
  };
}

export function platformRoutes(deps: AppDeps): Router {
  const r = Router();
  const names = cookieNames(deps.config.COOKIE_SECURE);

  // Host gating: the platform API does not exist on any other host (restaurant app, storefront, unknown hosts).
  // Uses the Host header set by the load balancer, NOT req.hostname: with `trust proxy` Express would take a
  // client-supplied X-Forwarded-Host, which the proxy passes through unchanged.
  r.use((req: Request, res: Response, next: NextFunction) => {
    const host = (req.headers.host ?? "").toLowerCase().replace(/:\d+$/, "");
    if (!deps.platform || !deps.config.PLATFORM_ADMIN_HOSTS.includes(host))
      throw Errors.notFound("route");
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  const assertPlatformOrigin = (req: Request) => {
    const origin = req.header("origin");
    if (!origin || !deps.config.PLATFORM_ADMIN_ORIGINS.includes(origin)) throw Errors.csrf();
  };

  /** Authenticated platform session; mutations need Origin + CSRF. `allowPending` only for MFA and logout. */
  const session =
    (opts: { allowPending?: boolean } = {}) =>
    async (req: Request, _res: Response, next: NextFunction) => {
      const token = (req.cookies as Record<string, string | undefined>)[names.platform];
      const ctx = await authenticatePlatform(deps, token, meta(req));
      if (!ctx) throw Errors.unauthenticated();
      if (!ctx.mfaVerified && !opts.allowPending)
        throw new AppError(401, "mfa_required", "Complete two-factor authentication");
      if (UNSAFE.has(req.method)) {
        assertPlatformOrigin(req);
        const sent = req.header("x-csrf-token") ?? "";
        if (!safeEqual(sent, platformCsrfToken(deps.config.SESSION_SECRET, ctx.sessionId)))
          throw Errors.csrf();
        await deps.limits.platformMutationPerSession(ctx.sessionId);
      }
      req.platform = ctx;
      next();
    };

  const operator = (req: Request): PlatformContext => {
    if (!req.platform) throw Errors.unauthenticated();
    return req.platform;
  };

  /** Permission check at the edge (use cases check again). A denial is written to the platform audit trail. */
  const can =
    (permission: PlatformPermission) =>
    async (req: Request, _res: Response, next: NextFunction) => {
      const ctx = operator(req);
      if (!ctx.permissions.has(permission)) {
        await recordPlatformAudit(platformServices(deps).db, ctx, {
          action: "platform.access_denied",
          outcome: "denied",
          targetType: "route",
          after: { method: req.method, path: req.path, permission },
        });
        throw Errors.forbidden(permission);
      }
      next();
    };

  const describe = (ctx: PlatformContext) => ({
    operator: {
      id: ctx.operatorId,
      email: ctx.email,
      displayName: ctx.displayName,
      role: ctx.role,
    },
    permissions: [...ctx.permissions],
    mfaVerified: ctx.mfaVerified,
    reauthValidUntil: reauthValidUntil(ctx),
    csrfToken: platformCsrfToken(deps.config.SESSION_SECRET, ctx.sessionId),
  });

  // ---------------------------------------------------------------- setup (one-time link from the bootstrap CLI)
  r.post("/auth/setup/begin", async (req, res) => {
    assertPlatformOrigin(req);
    await deps.limits.platformSetupPerIp(req.ip ?? "unknown");
    const { token } = parse(z.strictObject({ token: Token }), req.body);
    res.json(await beginOperatorSetup(deps, token, meta(req)));
  });

  r.post("/auth/setup/complete", async (req, res) => {
    assertPlatformOrigin(req);
    await deps.limits.platformSetupPerIp(req.ip ?? "unknown");
    const body = parse(
      z.strictObject({ token: Token, password: z.string().min(1).max(200), code: Code }),
      req.body,
    );
    res.json(await completeOperatorSetup(deps, body, meta(req)));
  });

  // ---------------------------------------------------------------- sign-in: password, then TOTP
  r.post("/auth/login", async (req, res) => {
    assertPlatformOrigin(req);
    const body = parse(
      z.strictObject({ email: z.email().max(254), password: z.string().min(1).max(200) }),
      req.body,
    );
    await deps.limits.platformLoginPerIp(req.ip ?? "unknown");
    await deps.limits.platformLoginPerEmail(body.email.toLowerCase());
    const result = await platformPasswordLogin(deps, body, meta(req));
    res.cookie(
      names.platform,
      result.token,
      platformCookieOptions(deps.config.COOKIE_SECURE, PENDING_SESSION_MINUTES * 60_000),
    );
    res.json({
      mfaRequired: true,
      csrfToken: platformCsrfToken(deps.config.SESSION_SECRET, result.sessionId),
    });
  });

  r.post("/auth/mfa", session({ allowPending: true }), async (req, res) => {
    const ctx = operator(req);
    await deps.limits.platformMfaPerSession(ctx.sessionId);
    const body = parse(
      z
        .strictObject({
          code: Code.optional(),
          recoveryCode: z.string().trim().min(12).max(20).optional(),
        })
        .refine((b) => (b.code ? 1 : 0) + (b.recoveryCode ? 1 : 0) === 1, "code or recoveryCode"),
      req.body,
    );
    const result = await verifyPlatformMfa(deps, ctx, body);
    res.cookie(
      names.platform,
      result.token,
      platformCookieOptions(
        deps.config.COOKIE_SECURE,
        result.absoluteExpiresAt.getTime() - Date.now(),
      ),
    );
    const verified = await authenticatePlatform(deps, result.token, meta(req));
    if (!verified) throw Errors.unauthenticated();
    res.json({ ...describe(verified), recoveryCodesRemaining: result.recoveryCodesRemaining });
  });

  r.post("/auth/reauth", session(), async (req, res) => {
    const body = parse(
      z.strictObject({ password: z.string().min(1).max(200), code: Code }),
      req.body,
    );
    res.json(await reauthenticatePlatform(deps, operator(req), body));
  });

  r.post("/auth/logout", session({ allowPending: true }), async (req, res) => {
    await platformLogout(deps, operator(req));
    res.clearCookie(names.platform, { path: "/" });
    res.status(204).end();
  });

  r.get("/auth/me", session(), (req, res) => {
    res.json(describe(operator(req)));
  });

  // ---------------------------------------------------------------- catalogue and restaurants
  r.get("/plans", session(), can("platform.view"), async (req, res) => {
    res.json({ plans: await listPlans(deps, operator(req)) });
  });

  r.get("/brands", session(), can("platform.view"), async (req, res) => {
    res.json({ brands: await listBrands(deps, operator(req)) });
  });

  r.get("/dashboard", session(), can("platform.view"), async (req, res) => {
    res.json(await getDashboard(deps, operator(req)));
  });

  r.get("/restaurants", session(), can("platform.view"), async (req, res) => {
    const filter = parse(
      z.strictObject({
        q: z.string().trim().max(100).optional(),
        status: z.enum(["active", "suspended", "closed"]).optional(),
        plan: z.enum(PROVISIONABLE_PLAN_CODES as [string, ...string[]]).optional(),
        sort: z.enum(RESTAURANT_SORTS).optional(),
        page: z.coerce.number().int().min(1).max(10_000).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).optional(),
      }),
      req.query,
    );
    res.json(await listRestaurants(deps, operator(req), filter));
  });

  r.post("/restaurants", session(), can("restaurants.create"), async (req, res) => {
    const key = parseIdempotencyKey(req.header("idempotency-key"));
    const input = parse(ProvisionRestaurantInput, req.body);
    const result = await provisionRestaurant(deps, operator(req), input, key);
    if (result.replayed) res.setHeader("Idempotent-Replayed", "true");
    res.status(result.status).json(result.body);
  });

  r.get("/restaurants/:id", session(), can("platform.view"), async (req, res) => {
    res.json(await getRestaurant(deps, operator(req), parse(Id, req.params["id"])));
  });

  r.post("/restaurants/:id/branches", session(), can("restaurants.create"), async (req, res) => {
    const key = parseIdempotencyKey(req.header("idempotency-key"));
    const tenantId = parse(Id, req.params["id"]);
    const input = parse(AddBranchInput, req.body);
    const result = await addBranch(deps, operator(req), tenantId, input, key);
    if (result.replayed) res.setHeader("Idempotent-Replayed", "true");
    res.status(result.status).json(result.body);
  });

  r.post("/restaurants/:id/suspend", session(), can("restaurants.suspend"), async (req, res) => {
    const tenantId = parse(Id, req.params["id"]);
    res.json(await suspendRestaurant(deps, operator(req), tenantId, parse(SuspendInput, req.body)));
  });

  r.post("/restaurants/:id/reactivate", session(), can("restaurants.suspend"), async (req, res) => {
    const tenantId = parse(Id, req.params["id"]);
    await reactivateRestaurant(deps, operator(req), tenantId, parse(ReactivateInput, req.body));
    res.status(204).end();
  });

  r.post("/restaurants/:id/invitations", session(), can("accounts.invite"), async (req, res) => {
    const tenantId = parse(Id, req.params["id"]);
    const body = parse(
      z.strictObject({
        locationId: z.uuid(),
        email: z.email().max(254),
        displayName: z.string().trim().min(1).max(80).nullish(),
      }),
      req.body,
    );
    res.status(201).json(await issueOwnerInvitation(deps, operator(req), tenantId, body));
  });

  r.delete("/invitations/:id", session(), can("accounts.invite"), async (req, res) => {
    await revokeInvitation(deps, operator(req), parse(Id, req.params["id"]));
    res.status(204).end();
  });

  r.post("/branches/:id/subscription", session(), can("subscriptions.manage"), async (req, res) => {
    const locationId = parse(Id, req.params["id"]);
    const input = parse(ChangeSubscriptionInput, req.body);
    res.status(201).json(await changeSubscription(deps, operator(req), locationId, input));
  });

  r.post("/users/:id/password-reset-link", session(), can("accounts.manage"), async (req, res) => {
    const userId = parse(Id, req.params["id"]);
    res.status(201).json(await issueOwnerPasswordResetLink(deps, operator(req), userId));
  });

  r.get("/audit", session(), can("platform.view"), async (req, res) => {
    const filter = parse(
      z.strictObject({
        tenantId: z.uuid().optional(),
        operator: z.string().trim().min(1).max(254).optional(),
        action: z
          .string()
          .trim()
          .regex(/^[a-z_.]{1,100}$/)
          .optional(),
        outcome: z.enum(["success", "denied", "failure"]).optional(),
        from: z.iso.datetime({ offset: true }).optional(),
        to: z.iso.datetime({ offset: true }).optional(),
        page: z.coerce.number().int().min(1).max(10_000).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).optional(),
      }),
      req.query,
    );
    res.json(
      await listPlatformAudit(deps, operator(req), {
        ...filter,
        from: filter.from ? new Date(filter.from) : undefined,
        to: filter.to ? new Date(filter.to) : undefined,
      }),
    );
  });

  r.get("/invitations", session(), can("platform.view"), async (req, res) => {
    const filter = parse(
      z.strictObject({
        status: z.enum(INVITATION_STATUSES).optional(),
        q: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).max(10_000).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).optional(),
      }),
      req.query,
    );
    res.json(await listInvitations(deps, operator(req), filter));
  });

  r.patch("/restaurants/:id", session(), can("restaurants.edit"), async (req, res) => {
    const tenantId = parse(Id, req.params["id"]);
    const input = parse(RestaurantProfileInput, req.body);
    res.json(await updateRestaurantProfile(deps, operator(req), tenantId, input));
  });

  for (const action of ["disable", "enable"] as const) {
    r.post(
      `/restaurants/:id/accounts/:userId/${action}`,
      session(),
      can("accounts.manage"),
      async (req, res) => {
        const tenantId = parse(Id, req.params["id"]);
        const userId = parse(Id, req.params["userId"]);
        const input = parse(AccountAccessInput, req.body);
        res.json(await setOwnerAccess(deps, operator(req), tenantId, userId, action, input));
      },
    );
  }

  r.post("/subscriptions/:id/suspend", session(), can("subscriptions.manage"), async (req, res) => {
    const id = parse(Id, req.params["id"]);
    res.json(
      await suspendSubscription(deps, operator(req), id, parse(SubscriptionStatusInput, req.body)),
    );
  });

  r.post(
    "/subscriptions/:id/reactivate",
    session(),
    can("subscriptions.manage"),
    async (req, res) => {
      const id = parse(Id, req.params["id"]);
      res.json(
        await reactivateSubscription(
          deps,
          operator(req),
          id,
          parse(SubscriptionStatusInput, req.body),
        ),
      );
    },
  );

  return r;
}
