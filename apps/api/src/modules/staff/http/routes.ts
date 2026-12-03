/**
 * Restaurant-side staff management API (Phase 2C). Mounted behind `requireStaff`: an authenticated staff session,
 * CSRF + Origin on every mutation, per-session mutation rate limit. Authorization lives in the service
 * (`staff.manage`, branch scope, owner protection, self-protection, no escalation); refused attempts are audited.
 * One-time links appear only in the response that created them; nothing here ever returns a token or its hash.
 */
import { type NextFunction, type Request, type Response, Router } from "express";
import { z } from "zod";
import type { AppDeps } from "../../../app/deps.js";
import { AppError } from "../../../shared/errors/app-error.js";
import { parse } from "../../../shared/http/validate.js";
import { staff } from "../../identity/http/middleware.js";
import {
  AccessInput,
  AddBranchInput,
  InvitationListQuery,
  InviteInput,
  MemberListQuery,
  RoleChangeInput,
  STAFF_DENIAL_CODES,
  addBranch,
  changeRole,
  getMember,
  inviteStaff,
  issueStaffPasswordReset,
  listBranches,
  listInvitations,
  listMembers,
  recordDenied,
  reissueStaffInvitation,
  revokeStaffInvitation,
  setMembershipAccess,
} from "../application/staff.js";

const Id = z.uuid();

export function staffRoutes(deps: AppDeps): Router {
  const r = Router();
  const param = (req: Request, name: string) => parse(Id, req.params[name]);
  const noStore = (res: Response) => res.setHeader("Cache-Control", "no-store");

  r.get("/staff/branches", async (req, res) => {
    res.json({ branches: await listBranches(deps, staff(req)) });
  });

  r.get("/staff/members", async (req, res) => {
    res.json(await listMembers(deps, staff(req), parse(MemberListQuery, req.query)));
  });

  r.get("/staff/members/:userId", async (req, res) => {
    res.json(await getMember(deps, staff(req), param(req, "userId")));
  });

  r.post("/staff/members/:userId/memberships", async (req, res) => {
    await addBranch(deps, staff(req), param(req, "userId"), parse(AddBranchInput, req.body));
    res.status(201).json({ ok: true });
  });

  r.patch("/staff/members/:userId/memberships/:locationId", async (req, res) => {
    res.json(
      await changeRole(
        deps,
        staff(req),
        param(req, "userId"),
        param(req, "locationId"),
        parse(RoleChangeInput, req.body),
      ),
    );
  });

  for (const action of ["disable", "enable"] as const) {
    r.post(`/staff/members/:userId/memberships/:locationId/${action}`, async (req, res) => {
      res.json(
        await setMembershipAccess(
          deps,
          staff(req),
          param(req, "userId"),
          param(req, "locationId"),
          action,
          parse(AccessInput, req.body),
        ),
      );
    });
  }

  r.post("/staff/members/:userId/password-reset", async (req, res) => {
    noStore(res);
    res.status(201).json(await issueStaffPasswordReset(deps, staff(req), param(req, "userId")));
  });

  r.get("/staff/invitations", async (req, res) => {
    res.json(await listInvitations(deps, staff(req), parse(InvitationListQuery, req.query)));
  });

  r.post("/staff/invitations", async (req, res) => {
    noStore(res);
    res.status(201).json(await inviteStaff(deps, staff(req), parse(InviteInput, req.body)));
  });

  r.post("/staff/invitations/:id/reissue", async (req, res) => {
    noStore(res);
    res.status(201).json(await reissueStaffInvitation(deps, staff(req), param(req, "id")));
  });

  r.delete("/staff/invitations/:id", async (req, res) => {
    await revokeStaffInvitation(deps, staff(req), param(req, "id"));
    res.status(204).end();
  });

  // Refused attempts (missing staff.manage, self-change, owner protection, role escalation, reset refusal) are
  // recorded in the restaurant audit trail, then answered normally by the global error handler.
  r.use(async (err: unknown, req: Request, _res: Response, next: NextFunction) => {
    const denied =
      err instanceof AppError &&
      err.status === 403 &&
      (STAFF_DENIAL_CODES.has(err.code) ||
        (err.code === "forbidden" && err.details?.["permission"] === "staff.manage"));
    if (denied && req.staff) {
      await recordDenied(deps, req.staff, {
        code: err.code,
        method: req.method,
        route: req.route ? String((req.route as { path: unknown }).path) : req.path,
      }).catch(() => undefined);
    }
    next(err);
  });

  return r;
}
