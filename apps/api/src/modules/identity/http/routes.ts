import { type Request, Router } from "express";
import { z } from "zod";
import type { AppDeps } from "../../../app/deps.js";
import { cookieNames, sessionCookieOptions } from "../../../infrastructure/security/cookies.js";
import { csrfTokenFor } from "../../../infrastructure/security/tokens.js";
import { parse } from "../../../shared/http/validate.js";
import { withTenantTransaction } from "../../../infrastructure/database/db.js";
import { resolveEntitlements } from "../../entitlements/index.js";
import { getLocationSettings } from "../../restaurants/index.js";
import { getTenantBrand } from "../../branding/index.js";
import {
  acceptInvitation,
  completePasswordReset,
  lookupInvitation,
  lookupPasswordReset,
} from "../application/onboarding.js";
import { login, logout } from "../application/sessions.js";
import { assertAllowedOrigin, requireStaff, staff } from "./middleware.js";
import type { StaffContext } from "../../../shared/types/access-context.js";

const LinkToken = z.string().min(1).max(200);
const NewPassword = z.string().min(1).max(200);

const LoginBody = z.strictObject({
  email: z.email().max(254),
  password: z.string().min(1).max(200),
  locationId: z.uuid().optional(),
});

export function identityRoutes(deps: AppDeps): Router {
  const r = Router();
  const names = cookieNames(deps.config.COOKIE_SECURE);

  r.post("/auth/login", async (req, res) => {
    assertAllowedOrigin(deps, req);
    const body = parse(LoginBody, req.body);
    await deps.limits.loginPerIp(req.ip ?? "unknown");
    await deps.limits.loginPerEmail(body.email.toLowerCase());
    const result = await login(deps, {
      ...body,
      ip: req.ip ?? null,
      userAgent: req.header("user-agent") ?? null,
      requestId: req.requestId,
    });
    res.cookie(
      names.staff,
      result.token,
      sessionCookieOptions(
        deps.config.COOKIE_SECURE,
        result.absoluteExpiresAt.getTime() - Date.now(),
      ),
    );
    res.status(200).json(await describeSession(deps, result.context));
  });

  r.post("/auth/logout", requireStaff(deps), async (req, res) => {
    const ctx = staff(req);
    await logout(deps, ctx);
    deps.realtime?.disconnectStaffSession(ctx.sessionId);
    res.clearCookie(names.staff, { path: "/" });
    res.status(204).end();
  });

  // ---- one-time links (owner activation, password reset). Public; the token is in the body, never in a URL.
  const linkMeta = (req: Request) => ({
    ip: req.ip ?? null,
    requestId: req.requestId,
  });

  r.post("/public/invitations/lookup", async (req, res) => {
    assertAllowedOrigin(deps, req);
    await deps.limits.invitationPerIp(req.ip ?? "unknown");
    const { token } = parse(z.strictObject({ token: LinkToken }), req.body);
    res.setHeader("Cache-Control", "no-store");
    res.json(await lookupInvitation(deps, token));
  });

  r.post("/public/invitations/accept", async (req, res) => {
    assertAllowedOrigin(deps, req);
    await deps.limits.invitationPerIp(req.ip ?? "unknown");
    const body = parse(
      z.strictObject({
        token: LinkToken,
        password: NewPassword,
        displayName: z.string().trim().min(1).max(80).nullish(),
      }),
      req.body,
    );
    res.json(await acceptInvitation(deps, body.token, body, linkMeta(req)));
  });

  r.post("/public/password-reset/lookup", async (req, res) => {
    assertAllowedOrigin(deps, req);
    await deps.limits.passwordResetPerIp(req.ip ?? "unknown");
    const { token } = parse(z.strictObject({ token: LinkToken }), req.body);
    res.setHeader("Cache-Control", "no-store");
    res.json(await lookupPasswordReset(deps, token));
  });

  r.post("/public/password-reset/complete", async (req, res) => {
    assertAllowedOrigin(deps, req);
    await deps.limits.passwordResetPerIp(req.ip ?? "unknown");
    const body = parse(z.strictObject({ token: LinkToken, password: NewPassword }), req.body);
    await completePasswordReset(deps, body.token, body.password, linkMeta(req));
    res.status(204).end();
  });

  r.get("/auth/me", requireStaff(deps), async (req, res) => {
    res.json(await describeSession(deps, staff(req)));
  });

  return r;
}

async function describeSession(deps: AppDeps, ctx: StaffContext) {
  return withTenantTransaction(deps.db, { tenantId: ctx.tenantId }, async (tx) => {
    const [location, entitlements, brand] = await Promise.all([
      getLocationSettings(tx, ctx.locationId),
      resolveEntitlements(tx, ctx.locationId),
      getTenantBrand(tx, ctx.tenantId),
    ]);
    return {
      user: { id: ctx.userId, displayName: ctx.displayName },
      role: ctx.role,
      permissions: [...ctx.permissions],
      location: { id: location.id, name: location.name, timeZone: location.timeZone },
      features: [...entitlements.features],
      brand,
      csrfToken: csrfTokenFor(deps.config.SESSION_SECRET, ctx.sessionId),
    };
  });
}
