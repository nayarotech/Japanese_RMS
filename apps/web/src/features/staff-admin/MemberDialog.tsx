"use client";
/**
 * One person's access to the owner's branches: change a role, give another branch, disable / re-enable a branch,
 * issue a password-reset link. Sensitive changes ask for confirmation (and a reason, for access changes). Actions the
 * owner cannot take are not offered (owners, oneself, resets of people who also work elsewhere); the API enforces
 * the same rules independently.
 */
import {
  MANAGEABLE_STAFF_ROLES,
  type ManageableStaffRole,
  type StaffBranchDto,
  type StaffMemberDetailDto,
  type StaffMembershipDto,
} from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { Badge, Banner, Button, Dialog, Spinner } from "../../components/ui";
import { ApiError, errorKey, staffApi } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { type FormSubmitEvent, field } from "../../lib/forms";
import { OneTimeLink } from "./OneTimeLink";

const INPUT = "h-11 w-full rounded-[10px] border border-line bg-white px-3";

type Pending =
  | { kind: "role"; m: StaffMembershipDto; role: ManageableStaffRole }
  | { kind: "disable" | "enable"; m: StaffMembershipDto };

export function MemberDialog({
  userId,
  branches,
  onClose,
  onChanged,
}: {
  userId: string;
  branches: StaffBranchDto[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const [member, setMember] = useState<StaffMemberDetailDto | null>(null);
  const [roles, setRoles] = useState<Record<string, ManageableStaffRole>>({});
  const [pending, setPending] = useState<Pending | null>(null);
  const [reset, setReset] = useState<{ resetUrl: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const m = await staffApi.get<StaffMemberDetailDto>(`/staff/members/${userId}`);
      setMember(m);
      setRoles(
        Object.fromEntries(
          m.memberships
            .filter((x) => x.role !== "owner")
            .map((x) => [x.locationId, x.role as ManageableStaffRole]),
        ),
      );
    } catch (err) {
      setError(t(errorKey(err)));
    }
  }, [userId, t]);
  useEffect(() => {
    void load();
  }, [load]);

  function explain(err: unknown): string {
    if (err instanceof ApiError) {
      const known = [
        "staff_self_change",
        "staff_owner_protected",
        "staff_role_not_allowed",
        "staff_reset_not_allowed",
        "membership_changed",
        "already_member",
      ];
      if (known.includes(err.code)) return t(`staffAdmin.errors.${err.code}`);
      if (err.status === 429) return t("auth.rateLimited");
    }
    return t(errorKey(err));
  }

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(done);
      onChanged();
    } catch (err) {
      setError(explain(err));
    } finally {
      setBusy(false);
      setPending(null);
      await load();
    }
  }

  function confirmPending(e: FormSubmitEvent) {
    e.preventDefault();
    if (!pending || !member) return;
    const base = `/staff/members/${member.userId}/memberships/${pending.m.locationId}`;
    if (pending.kind === "role") {
      const { m, role } = pending;
      void act(
        () => staffApi.send("PATCH", base, { role, currentRole: m.role }),
        t("staffAdmin.member.roleChanged", { role: t(`staffRoles.${role}`) }),
      );
      return;
    }
    const reason = field(new FormData(e.currentTarget), "reason").trim();
    void act(
      () => staffApi.send("POST", `${base}/${pending.kind}`, { reason }),
      pending.kind === "disable"
        ? t("staffAdmin.member.disabledDone")
        : t("staffAdmin.member.enabledDone"),
    );
  }

  function addBranch(e: FormSubmitEvent) {
    e.preventDefault();
    if (!member) return;
    const f = new FormData(e.currentTarget);
    const locationId = field(f, "locationId");
    void act(
      () =>
        staffApi.send("POST", `/staff/members/${member.userId}/memberships`, {
          locationId,
          role: field(f, "role"),
        }),
      t("staffAdmin.member.branchAdded", {
        branch: branches.find((b) => b.id === locationId)?.name ?? "",
      }),
    );
  }

  async function issueReset() {
    if (!member) return;
    setBusy(true);
    setError(null);
    try {
      setReset(
        await staffApi.send<{ resetUrl: string; expiresAt: string }>(
          "POST",
          `/staff/members/${member.userId}/password-reset`,
        ),
      );
    } catch (err) {
      setError(explain(err));
    } finally {
      setBusy(false);
    }
  }

  const locked = !member || member.isSelf || member.isOwner;
  const unassigned = member
    ? branches.filter((b) => !member.memberships.some((m) => m.locationId === b.id))
    : [];

  return (
    <Dialog
      title={member ? member.displayName : t("staffAdmin.member.title")}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      {!member ? (
        error ? (
          <Banner>{error}</Banner>
        ) : (
          <Spinner label={t("common.loading")} />
        )
      ) : (
        <div className="space-y-5">
          <p className="text-[14px] break-all text-ink-2">{member.email}</p>
          {member.isSelf && <Banner tone="info">{t("staffAdmin.member.selfNote")}</Banner>}
          {member.isOwner && !member.isSelf && (
            <Banner tone="info">{t("staffAdmin.member.ownerNote")}</Banner>
          )}
          {notice && <Banner tone="ok">{notice}</Banner>}
          {error && <Banner>{error}</Banner>}

          <section aria-labelledby="memberships-h" className="space-y-2">
            <h3 id="memberships-h" className="text-[15px] font-semibold">
              {t("staffAdmin.member.branches")}
            </h3>
            <ul className="space-y-2">
              {member.memberships.map((m) => {
                const editable = !locked && m.role !== "owner";
                const selected = roles[m.locationId];
                return (
                  <li
                    key={m.locationId}
                    className="space-y-2 rounded-[12px] border border-line p-3"
                    data-testid={`membership-${m.locationName}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">{m.locationName}</span>
                      <span className="flex items-center gap-2">
                        <Badge tone="neutral">{t(`staffRoles.${m.role}`)}</Badge>
                        <Badge tone={m.status === "active" ? "light" : "dark"}>
                          {t(`staffAdmin.status.${m.status}`)}
                        </Badge>
                      </span>
                    </div>
                    {m.status === "disabled" && (
                      <p className="text-[12px] text-muted">
                        {t("staffAdmin.member.disabledSince", {
                          at: m.disabledAt ? formatDateTime(m.disabledAt, locale) : "—",
                          reason: m.disabledReason ?? "—",
                        })}
                      </p>
                    )}
                    {editable && selected && (
                      <div className="flex flex-wrap items-end gap-2">
                        <label className="min-w-40 flex-1 text-[13px] font-medium">
                          {t("staffAdmin.fields.role")}
                          <select
                            aria-label={t("staffAdmin.fields.role")}
                            value={selected}
                            disabled={busy}
                            onChange={(e) =>
                              setRoles((r) => ({
                                ...r,
                                [m.locationId]: e.target.value as ManageableStaffRole,
                              }))
                            }
                            className={`mt-1 ${INPUT}`}
                          >
                            {MANAGEABLE_STAFF_ROLES.map((r) => (
                              <option key={r} value={r}>
                                {t(`staffRoles.${r}`)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <Button
                          className="h-11 px-3"
                          disabled={busy || selected === m.role}
                          onClick={() => setPending({ kind: "role", m, role: selected })}
                        >
                          {t("staffAdmin.member.changeRole")}
                        </Button>
                        <Button
                          variant={m.status === "active" ? "brand" : "dark"}
                          className="h-11 px-3"
                          disabled={busy}
                          onClick={() =>
                            setPending({ kind: m.status === "active" ? "disable" : "enable", m })
                          }
                        >
                          {m.status === "active"
                            ? t("staffAdmin.member.disable")
                            : t("staffAdmin.member.enable")}
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>

          {!locked && unassigned.length > 0 && (
            <form onSubmit={addBranch} className="space-y-2" aria-labelledby="add-branch-h">
              <h3 id="add-branch-h" className="text-[15px] font-semibold">
                {t("staffAdmin.member.addBranch")}
              </h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
                <label className="text-[13px] font-medium">
                  {t("staffAdmin.fields.branch")}
                  <select
                    name="locationId"
                    aria-label={t("staffAdmin.fields.branch")}
                    className={`mt-1 ${INPUT}`}
                  >
                    {unassigned.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-[13px] font-medium">
                  {t("staffAdmin.fields.role")}
                  <select
                    name="role"
                    aria-label={t("staffAdmin.fields.role")}
                    defaultValue="waiter"
                    className={`mt-1 ${INPUT}`}
                  >
                    {MANAGEABLE_STAFF_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {t(`staffRoles.${r}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <Button type="submit" variant="dark" className="h-11 self-end px-4" disabled={busy}>
                  {t("staffAdmin.member.assign")}
                </Button>
              </div>
            </form>
          )}

          {!locked && (
            <section aria-labelledby="reset-h" className="space-y-2">
              <h3 id="reset-h" className="text-[15px] font-semibold">
                {t("staffAdmin.member.passwordReset")}
              </h3>
              {member.passwordReset === "allowed" ? (
                reset ? (
                  <OneTimeLink
                    label={t("staffAdmin.member.resetLinkLabel")}
                    url={reset.resetUrl}
                    expiresAt={reset.expiresAt}
                    note={t("staffAdmin.member.resetNote")}
                  />
                ) : (
                  <Button className="h-11 px-4" disabled={busy} onClick={() => void issueReset()}>
                    {t("staffAdmin.member.issueReset")}
                  </Button>
                )
              ) : (
                <p className="text-[13px] text-muted">{t("staffAdmin.member.resetUnavailable")}</p>
              )}
            </section>
          )}

          {member.invitations.length > 0 && (
            <section aria-labelledby="inv-h" className="space-y-1">
              <h3 id="inv-h" className="text-[15px] font-semibold">
                {t("staffAdmin.member.invitations")}
              </h3>
              <ul className="space-y-1 text-[13px] text-ink-2">
                {member.invitations.map((i) => (
                  <li key={i.id}>
                    {i.locationName} · {t(`staffRoles.${i.role}`)} ·{" "}
                    {t(`staffAdmin.invitationStatus.${i.status}`)} ·{" "}
                    {formatDateTime(i.createdAt, locale)}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <Button className="h-12 w-full" disabled={busy} onClick={onClose}>
            {t("common.close")}
          </Button>
        </div>
      )}

      {pending && member && (
        <Dialog
          title={
            pending.kind === "role"
              ? t("staffAdmin.confirm.roleTitle")
              : pending.kind === "disable"
                ? t("staffAdmin.confirm.disableTitle")
                : t("staffAdmin.confirm.enableTitle")
          }
          onClose={() => {
            if (!busy) setPending(null);
          }}
        >
          <form onSubmit={confirmPending} className="space-y-3">
            <p className="text-[14px] text-ink-2">
              {pending.kind === "role"
                ? t("staffAdmin.confirm.roleBody", {
                    name: member.displayName,
                    branch: pending.m.locationName,
                    from: t(`staffRoles.${pending.m.role}`),
                    to: t(`staffRoles.${pending.role}`),
                  })
                : pending.kind === "disable"
                  ? t("staffAdmin.confirm.disableBody", {
                      name: member.displayName,
                      branch: pending.m.locationName,
                    })
                  : t("staffAdmin.confirm.enableBody", {
                      name: member.displayName,
                      branch: pending.m.locationName,
                    })}
            </p>
            {pending.kind === "role" && pending.role === "manager" && (
              <Banner tone="info">{t("staffAdmin.invite.managerWarning")}</Banner>
            )}
            {pending.kind !== "role" && (
              <label className="block text-[14px] font-medium">
                {t("staffAdmin.fields.reason")}
                <input
                  name="reason"
                  required
                  minLength={3}
                  maxLength={500}
                  className={`mt-1 ${INPUT}`}
                />
                <span className="mt-1 block text-[12px] text-muted">
                  {t("staffAdmin.confirm.reasonHint")}
                </span>
              </label>
            )}
            <div className="grid grid-cols-2 gap-2">
              <Button className="h-12" disabled={busy} onClick={() => setPending(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                type="submit"
                variant={pending.kind === "disable" ? "brand" : "dark"}
                className="h-12"
                disabled={busy}
              >
                {pending.kind === "role"
                  ? t("staffAdmin.member.changeRole")
                  : pending.kind === "disable"
                    ? t("staffAdmin.member.disable")
                    : t("staffAdmin.member.enable")}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </Dialog>
  );
}
