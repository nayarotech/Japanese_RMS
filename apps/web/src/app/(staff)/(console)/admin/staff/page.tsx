"use client";
/**
 * スタッフ管理 (Staff Management), Phase 2C. Owners invite employees, change roles and branches, disable/re-enable
 * access and issue password-reset links, without FORRES. Lists are searched, filtered and paginated on the server.
 * The navigation shows this page only with `staff.manage`; the API enforces every rule independently.
 */
import type {
  IssuedStaffInvitationDto,
  StaffBranchDto,
  StaffInvitationStatus,
  StaffInvitationsResponse,
  StaffMembersResponse,
} from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { LangToggle } from "../../../../../components/LangToggle";
import { PageHeader } from "../../../../../components/PageHeader";
import { Badge, Banner, Button, ConfirmButton, Spinner } from "../../../../../components/ui";
import { InviteDialog } from "../../../../../features/staff-admin/InviteDialog";
import { MemberDialog } from "../../../../../features/staff-admin/MemberDialog";
import { OneTimeLink } from "../../../../../features/staff-admin/OneTimeLink";
import { useStaff } from "../../../../../features/staff/StaffProvider";
import { ApiError, errorKey, staffApi } from "../../../../../lib/api";
import { formatDateTime } from "../../../../../lib/format";

const PAGE_SIZE = 20;
const SELECT = "h-11 rounded-[10px] border border-line bg-white px-3 text-[14px]";

type Tab = "members" | "invitations";

export default function StaffAdminPage() {
  const t = useTranslations();
  const { can } = useStaff();
  const [tab, setTab] = useState<Tab>("members");
  const [branches, setBranches] = useState<StaffBranchDto[] | null>(null);
  const [inviting, setInviting] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const allowed = can("staff.manage");

  useEffect(() => {
    if (!allowed) return;
    staffApi
      .get<{ branches: StaffBranchDto[] }>("/staff/branches")
      .then((r) => setBranches(r.branches))
      .catch((err: unknown) => setError(t(errorKey(err))));
  }, [allowed, t]);

  if (!allowed)
    return (
      <>
        <PageHeader title={t("staffAdmin.title")} />
        <section className="p-6">
          <Banner>{t("errors.forbidden")}</Banner>
        </section>
      </>
    );

  return (
    <>
      <PageHeader title={t("staffAdmin.title")}>
        <Button
          variant="dark"
          className="h-11 px-4"
          disabled={!branches?.length}
          onClick={() => setInviting(true)}
        >
          + {t("staffAdmin.invite.open")}
        </Button>
        <LangToggle />
      </PageHeader>
      <section className="min-h-0 flex-1 overflow-y-auto bg-canvas p-4 sm:p-6">
        {error && (
          <div className="mb-4">
            <Banner>{error}</Banner>
          </div>
        )}
        <div role="tablist" aria-label={t("staffAdmin.title")} className="mb-4 flex gap-2">
          {(["members", "invitations"] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
              className={`h-10 rounded-full px-4 text-[14px] font-semibold ${tab === k ? "bg-ink text-white" : "bg-white text-ink-2 border border-line"}`}
            >
              {t(`staffAdmin.tabs.${k}`)}
            </button>
          ))}
        </div>
        {!branches ? (
          <Spinner label={t("common.loading")} />
        ) : tab === "members" ? (
          <MembersTab branches={branches} refresh={refresh} />
        ) : (
          <InvitationsTab refresh={refresh} onChanged={() => setRefresh((n) => n + 1)} />
        )}
      </section>
      {inviting && branches && (
        <InviteDialog
          branches={branches}
          onClose={() => setInviting(false)}
          onIssued={() => setRefresh((n) => n + 1)}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------- staff list

function MembersTab({ branches, refresh }: { branches: StaffBranchDto[]; refresh: number }) {
  const t = useTranslations();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [role, setRole] = useState("");
  const [status, setStatus] = useState("");
  const [locationId, setLocationId] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<StaffMembersResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [changed, setChanged] = useState(0);

  const load = useCallback(() => {
    const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    if (query) params.set("q", query);
    if (role) params.set("role", role);
    if (status) params.set("status", status);
    if (locationId) params.set("locationId", locationId);
    staffApi
      .get<StaffMembersResponse>(`/staff/members?${params.toString()}`)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((err: unknown) => setError(t(errorKey(err))));
  }, [page, query, role, status, locationId, t]);
  useEffect(() => {
    load();
  }, [load, refresh, changed]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const filter = (set: (v: string) => void) => (e: { target: { value: string } }) => {
    set(e.target.value);
    setPage(1);
  };

  return (
    <div className="space-y-4">
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(q.trim());
          setPage(1);
        }}
        className="flex flex-wrap gap-2"
      >
        <label className="sr-only" htmlFor="staff-q">
          {t("staffAdmin.filters.search")}
        </label>
        <input
          id="staff-q"
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("staffAdmin.filters.search")}
          className="h-11 min-w-0 flex-1 basis-56 rounded-[10px] border border-line bg-white px-3"
        />
        <select
          aria-label={t("staffAdmin.filters.role")}
          value={role}
          onChange={filter(setRole)}
          className={SELECT}
        >
          <option value="">{t("staffAdmin.filters.allRoles")}</option>
          {(["owner", "manager", "cashier", "waiter", "kitchen"] as const).map((r) => (
            <option key={r} value={r}>
              {t(`staffRoles.${r}`)}
            </option>
          ))}
        </select>
        <select
          aria-label={t("staffAdmin.filters.status")}
          value={status}
          onChange={filter(setStatus)}
          className={SELECT}
        >
          <option value="">{t("staffAdmin.filters.allStatuses")}</option>
          <option value="active">{t("staffAdmin.status.active")}</option>
          <option value="disabled">{t("staffAdmin.status.disabled")}</option>
        </select>
        {branches.length > 1 && (
          <select
            aria-label={t("staffAdmin.filters.branch")}
            value={locationId}
            onChange={filter(setLocationId)}
            className={SELECT}
          >
            <option value="">{t("staffAdmin.filters.allBranches")}</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        )}
        <Button type="submit" className="h-11 px-4">
          {t("staffAdmin.filters.apply")}
        </Button>
      </form>

      {error && <Banner>{error}</Banner>}
      {!data ? (
        <Spinner label={t("common.loading")} />
      ) : data.members.length === 0 ? (
        <p className="rounded-[12px] border border-dashed border-line bg-white p-6 text-center text-[14px] text-muted">
          {query || role || status || locationId
            ? t("staffAdmin.empty.filtered")
            : t("staffAdmin.empty.members")}
        </p>
      ) : (
        <ul
          aria-label={t("staffAdmin.tabs.members")}
          className="divide-y divide-line-soft rounded-[12px] border border-line bg-white"
        >
          {data.members.map((m) => (
            <li
              key={m.userId}
              className="flex flex-wrap items-center gap-3 px-4 py-3"
              data-testid="staff-row"
            >
              <div className="min-w-0 flex-1 basis-48">
                <p className="truncate text-[15px] font-semibold">
                  {m.displayName}
                  {m.isSelf && (
                    <span className="ml-2 text-[12px] font-normal text-muted">
                      {t("staffAdmin.you")}
                    </span>
                  )}
                </p>
                <p className="truncate text-[13px] text-muted">{m.email}</p>
              </div>
              <div className="flex min-w-0 flex-1 basis-56 flex-col gap-1">
                {m.memberships.map((x) => (
                  <p key={x.locationId} className="flex flex-wrap items-center gap-1.5 text-[13px]">
                    <span className="text-ink-2">{x.locationName}</span>
                    <Badge tone="neutral">{t(`staffRoles.${x.role}`)}</Badge>
                    {x.status === "disabled" && (
                      <Badge tone="dark">{t("staffAdmin.status.disabled")}</Badge>
                    )}
                  </p>
                ))}
              </div>
              <Button
                className="h-10 px-4"
                aria-label={t("staffAdmin.openNamed", { name: m.displayName })}
                onClick={() => setOpen(m.userId)}
              >
                {t("staffAdmin.open")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {data && pages > 1 && <Pager page={page} pages={pages} total={data.total} onPage={setPage} />}
      {open && (
        <MemberDialog
          userId={open}
          branches={branches}
          onClose={() => setOpen(null)}
          onChanged={() => setChanged((n) => n + 1)}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- invitations

function InvitationsTab({ refresh, onChanged }: { refresh: number; onChanged: () => void }) {
  const t = useTranslations();
  const locale = useLocale();
  const [status, setStatus] = useState<StaffInvitationStatus | "">("pending");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<StaffInvitationsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<IssuedStaffInvitationDto | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    if (status) params.set("status", status);
    staffApi
      .get<StaffInvitationsResponse>(`/staff/invitations?${params.toString()}`)
      .then(setData)
      .catch((err: unknown) => setError(t(errorKey(err))));
  }, [page, status, t]);
  useEffect(() => {
    load();
  }, [load, refresh]);

  async function act(fn: () => Promise<IssuedStaffInvitationDto | undefined>) {
    setBusy(true);
    setError(null);
    try {
      const res = await fn();
      setIssued(res ?? null);
      onChanged();
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === "staff_owner_protected"
          ? t("staffAdmin.errors.staff_owner_protected")
          : t(errorKey(err)),
      );
    } finally {
      setBusy(false);
    }
  }

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={t("staffAdmin.filters.status")}
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as StaffInvitationStatus | "");
            setPage(1);
          }}
          className={SELECT}
        >
          <option value="">{t("staffAdmin.filters.allStatuses")}</option>
          {(["pending", "expired", "accepted", "revoked"] as const).map((s) => (
            <option key={s} value={s}>
              {t(`staffAdmin.invitationStatus.${s}`)}
            </option>
          ))}
        </select>
      </div>
      {issued?.activationUrl && (
        <OneTimeLink
          label={t("staffAdmin.invite.linkLabelFor", { email: issued.email })}
          url={issued.activationUrl}
          expiresAt={issued.expiresAt}
          note={t("staffAdmin.link.deliveryNote")}
        />
      )}
      {error && <Banner>{error}</Banner>}
      {!data ? (
        <Spinner label={t("common.loading")} />
      ) : data.invitations.length === 0 ? (
        <p className="rounded-[12px] border border-dashed border-line bg-white p-6 text-center text-[14px] text-muted">
          {t("staffAdmin.empty.invitations")}
        </p>
      ) : (
        <ul
          aria-label={t("staffAdmin.tabs.invitations")}
          className="divide-y divide-line-soft rounded-[12px] border border-line bg-white"
        >
          {data.invitations.map((i) => {
            const restaurantManaged = i.role !== "owner";
            return (
              <li
                key={i.id}
                className="flex flex-wrap items-center gap-3 px-4 py-3"
                data-testid="invitation-row"
              >
                <div className="min-w-0 flex-1 basis-56">
                  <p className="truncate text-[15px] font-semibold">{i.email}</p>
                  <p className="text-[13px] text-muted">
                    {i.locationName} · {t(`staffRoles.${i.role}`)} ·{" "}
                    {t("staffAdmin.invitations.expires", {
                      at: formatDateTime(i.expiresAt, locale),
                    })}
                  </p>
                </div>
                <Badge tone={i.status === "pending" ? "brand" : "neutral"}>
                  {t(`staffAdmin.invitationStatus.${i.status}`)}
                </Badge>
                {restaurantManaged && i.status === "pending" && (
                  <ConfirmButton
                    label={t("staffAdmin.invitations.revoke")}
                    message={t("staffAdmin.invitations.revokeConfirm", { email: i.email })}
                    confirmLabel={t("staffAdmin.invitations.revoke")}
                    cancelLabel={t("common.cancel")}
                    className="h-10 px-3"
                    onConfirm={() =>
                      void act(() => staffApi.send("DELETE", `/staff/invitations/${i.id}`))
                    }
                  />
                )}
                {restaurantManaged && i.status !== "accepted" && (
                  <Button
                    className="h-10 px-3"
                    disabled={busy}
                    onClick={() =>
                      void act(() =>
                        staffApi.send<IssuedStaffInvitationDto>(
                          "POST",
                          `/staff/invitations/${i.id}/reissue`,
                        ),
                      )
                    }
                  >
                    {t("staffAdmin.invitations.reissue")}
                  </Button>
                )}
                {!restaurantManaged && (
                  <span className="text-[12px] text-muted">
                    {t("staffAdmin.invitations.forres")}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {data && pages > 1 && <Pager page={page} pages={pages} total={data.total} onPage={setPage} />}
    </div>
  );
}

function Pager({
  page,
  pages,
  total,
  onPage,
}: {
  page: number;
  pages: number;
  total: number;
  onPage: (p: number) => void;
}) {
  const t = useTranslations("staffAdmin.pager");
  return (
    <nav aria-label={t("label")} className="flex items-center justify-between gap-2">
      <span className="text-[13px] text-muted">{t("summary", { page, pages, total })}</span>
      <span className="flex gap-2">
        <Button className="h-10 px-3" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          {t("prev")}
        </Button>
        <Button className="h-10 px-3" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          {t("next")}
        </Button>
      </span>
    </nav>
  );
}
