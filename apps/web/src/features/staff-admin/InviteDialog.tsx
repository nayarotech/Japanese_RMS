"use client";
/**
 * Guided staff invitation: details -> review -> one-time link. The link is shown once, with its expiry, for the
 * pilot copy-link procedure (email delivery is a later phase). Roles offered are the ones the restaurant manages
 * itself; owner accounts are FORRES's.
 */
import {
  type IssuedStaffInvitationDto,
  MANAGEABLE_STAFF_ROLES,
  type ManageableStaffRole,
  type StaffBranchDto,
} from "@restaurant-platform/contracts";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Banner, Button, Dialog } from "../../components/ui";
import { ApiError, errorKey, staffApi } from "../../lib/api";
import { type FormSubmitEvent, field } from "../../lib/forms";
import { OneTimeLink } from "./OneTimeLink";

const INPUT = "mt-1 h-11 w-full rounded-[10px] border border-line bg-white px-3";

interface Draft {
  email: string;
  displayName: string;
  role: ManageableStaffRole;
  locationId: string;
}

export function InviteDialog({
  branches,
  onClose,
  onIssued,
}: {
  branches: StaffBranchDto[];
  onClose: () => void;
  onIssued: () => void;
}) {
  const t = useTranslations();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [issued, setIssued] = useState<IssuedStaffInvitationDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const branchName = (id: string) => branches.find((b) => b.id === id)?.name ?? "";

  function review(e: FormSubmitEvent) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setDraft({
      email: field(f, "email").trim(),
      displayName: field(f, "displayName").trim(),
      role: field(f, "role") as ManageableStaffRole,
      locationId: field(f, "locationId"),
    });
    setError(null);
    setReviewing(true);
  }

  async function send() {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      const res = await staffApi.send<IssuedStaffInvitationDto>("POST", "/staff/invitations", {
        email: draft.email,
        role: draft.role,
        locationId: draft.locationId,
        ...(draft.displayName ? { displayName: draft.displayName } : {}),
      });
      setIssued(res);
      onIssued();
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === "already_member"
          ? t("staffAdmin.errors.alreadyMember")
          : err instanceof ApiError && err.code === "validation_failed"
            ? t("staffAdmin.errors.invalidInvite")
            : t(errorKey(err)),
      );
      setReviewing(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={t("staffAdmin.invite.title")}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      {issued?.activationUrl ? (
        <div className="space-y-4">
          <Banner tone="ok">
            {t("staffAdmin.invite.issued", {
              email: issued.email,
              role: t(`staffRoles.${issued.role}`),
            })}
          </Banner>
          <OneTimeLink
            label={t("staffAdmin.invite.linkLabel")}
            url={issued.activationUrl}
            expiresAt={issued.expiresAt}
            note={t("staffAdmin.link.deliveryNote")}
          />
          <Button variant="dark" className="h-12 w-full" onClick={onClose}>
            {t("staffAdmin.done")}
          </Button>
        </div>
      ) : reviewing && draft ? (
        <div className="space-y-4">
          <h3 className="text-[15px] font-semibold">{t("staffAdmin.invite.review")}</h3>
          <dl className="space-y-2 rounded-[12px] bg-chip p-4 text-[14px]">
            {(
              [
                ["email", draft.email],
                ["displayName", draft.displayName || "—"],
                ["role", t(`staffRoles.${draft.role}`)],
                ["branch", branchName(draft.locationId)],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4">
                <dt className="text-muted">{t(`staffAdmin.fields.${k}`)}</dt>
                <dd className="text-right font-medium break-all">{v}</dd>
              </div>
            ))}
          </dl>
          {draft.role === "manager" && (
            <Banner tone="info">{t("staffAdmin.invite.managerWarning")}</Banner>
          )}
          <p className="text-[13px] text-ink-2">{t("staffAdmin.invite.reviewNote")}</p>
          {error && <Banner>{error}</Banner>}
          <div className="grid grid-cols-2 gap-2">
            <Button className="h-12" disabled={busy} onClick={() => setReviewing(false)}>
              {t("common.back")}
            </Button>
            <Button variant="dark" className="h-12" disabled={busy} onClick={() => void send()}>
              {t("staffAdmin.invite.send")}
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={review} className="space-y-3">
          {error && <Banner>{error}</Banner>}
          <label className="block text-[14px] font-medium">
            {t("staffAdmin.fields.email")}
            <input
              name="email"
              type="email"
              required
              maxLength={254}
              autoComplete="off"
              defaultValue={draft?.email}
              className={INPUT}
            />
          </label>
          <label className="block text-[14px] font-medium">
            {t("staffAdmin.fields.displayNameOptional")}
            <input
              name="displayName"
              maxLength={80}
              autoComplete="off"
              defaultValue={draft?.displayName}
              className={INPUT}
            />
          </label>
          <label className="block text-[14px] font-medium">
            {t("staffAdmin.fields.role")}
            <select
              name="role"
              aria-label={t("staffAdmin.fields.role")}
              required
              defaultValue={draft?.role ?? "cashier"}
              className={INPUT}
            >
              {MANAGEABLE_STAFF_ROLES.map((r) => (
                <option key={r} value={r}>
                  {t(`staffRoles.${r}`)}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-[12px] text-muted">
              {t("staffAdmin.invite.roleHint")}
            </span>
          </label>
          <label className="block text-[14px] font-medium">
            {t("staffAdmin.fields.branch")}
            <select
              name="locationId"
              aria-label={t("staffAdmin.fields.branch")}
              required
              defaultValue={draft?.locationId ?? branches[0]?.id}
              className={INPUT}
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2 pt-1">
            <Button className="h-12" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="dark" className="h-12">
              {t("staffAdmin.invite.next")}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
