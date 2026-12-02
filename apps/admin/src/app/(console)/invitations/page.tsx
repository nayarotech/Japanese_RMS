"use client";
/** Owner invitations across restaurants (no tokens are ever listed). Reissue creates a NEW one-time link. */
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import {
  Banner,
  Button,
  DataTable,
  EmptyState,
  OneTimeSecret,
  PageHeader,
  Pagination,
  Select,
  Spinner,
  StatusBadge,
  TextInput,
  td,
  th,
} from "../../../components/ui";
import { ApiError, platformApi } from "../../../lib/api";
import { formatDateTime } from "../../../lib/format";
import { useSession } from "../../../lib/session";
import type { IssuedInvitation } from "../../../lib/types";
import { useApiGet } from "../../../lib/useApi";
import { field } from "../../../lib/forms";

interface Row {
  id: string;
  tenantId: string;
  locationId: string;
  restaurantName: string;
  branchName: string;
  email: string;
  role: string;
  status: "pending" | "expired" | "accepted" | "revoked";
  expiresAt: string;
  createdAt: string;
}

export default function InvitationsPage() {
  const t = useTranslations("invitations");
  const ta = useTranslations("accounts");
  const tc = useTranslations("common");
  const locale = useLocale();
  const { can } = useSession();
  const [status, setStatus] = useState("pending");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [secret, setSecret] = useState<IssuedInvitation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const path = useMemo(() => {
    const s = new URLSearchParams({ page: String(page), pageSize: "25" });
    if (status) s.set("status", status);
    if (q) s.set("q", q);
    return `/invitations?${s.toString()}`;
  }, [status, q, page]);
  const {
    data,
    error: loadError,
    loading,
    reload,
  } = useApiGet<{ invitations: Row[]; total: number; page: number; pageSize: number }>(path);

  async function act(fn: () => Promise<void>) {
    setError(null);
    try {
      await fn();
      await reload();
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === "already_member"
          ? ta("alreadyMember")
          : err instanceof ApiError && err.status === 403
            ? tc("notAllowed")
            : tc("actionFailed"),
      );
    }
  }

  return (
    <>
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      <Banner tone="info">{t("pilotNote")}</Banner>
      <form
        role="search"
        className="my-3 grid gap-2 rounded-lg border border-line bg-panel p-3 sm:grid-cols-[1fr_12rem_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          setQ(field(new FormData(e.currentTarget), "q").trim());
          setPage(1);
        }}
      >
        <label className="sr-only" htmlFor="inv-q">
          {t("search")}
        </label>
        <TextInput id="inv-q" name="q" placeholder={t("searchPlaceholder")} maxLength={100} />
        <label className="sr-only" htmlFor="inv-status">
          {t("statusFilter")}
        </label>
        <Select
          id="inv-status"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="">{t("all")}</option>
          {(["pending", "expired", "accepted", "revoked"] as const).map((s) => (
            <option key={s} value={s}>
              {t(`statuses.${s}`)}
            </option>
          ))}
        </Select>
        <Button type="submit" variant="primary">
          {tc("search")}
        </Button>
      </form>
      {error && <Banner>{error}</Banner>}
      {secret?.activationUrl && (
        <div className="mb-3">
          <OneTimeSecret
            label={ta("activationLinkFor", { email: secret.email })}
            value={secret.activationUrl}
            expiresAt={formatDateTime(secret.expiresAt, locale)}
            note={ta("pilotDelivery")}
          />
        </div>
      )}
      {loadError && <Banner>{tc("loadFailed")}</Banner>}
      {loading && !data && <Spinner label={tc("loading")} />}
      {data && data.invitations.length === 0 && <EmptyState title={t("empty")} />}
      {data && data.invitations.length > 0 && (
        <>
          <DataTable label={t("title")}>
            <thead>
              <tr>
                <th className={th}>{t("restaurant")}</th>
                <th className={th}>{ta("email")}</th>
                <th className={th}>{ta("status")}</th>
                <th className={th}>{ta("expires")}</th>
                <th className={th}>{ta("issued")}</th>
                <th className={th}>
                  <span className="sr-only">{ta("actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.invitations.map((i) => (
                <tr key={i.id}>
                  <td className={td}>
                    <Link
                      className="text-accent underline"
                      href={`/restaurants/${i.tenantId}?tab=accounts`}
                    >
                      {i.restaurantName}
                    </Link>
                    <span className="block text-[12px] text-muted">{i.branchName}</span>
                  </td>
                  <td className={`${td} break-all`}>{i.email}</td>
                  <td className={td}>
                    <StatusBadge status={i.status} />
                  </td>
                  <td className={`${td} whitespace-nowrap`}>
                    {formatDateTime(i.expiresAt, locale)}
                  </td>
                  <td className={`${td} whitespace-nowrap`}>
                    {formatDateTime(i.createdAt, locale)}
                  </td>
                  <td className={`${td} whitespace-nowrap text-right`}>
                    {can("accounts.invite") && i.status === "pending" && (
                      <Button
                        size="sm"
                        onClick={() =>
                          void act(() => platformApi.send("DELETE", `/invitations/${i.id}`))
                        }
                      >
                        {ta("revoke")}
                      </Button>
                    )}
                    {can("accounts.invite") &&
                      (i.status === "expired" || i.status === "revoked") && (
                        <Button
                          size="sm"
                          onClick={() =>
                            void act(async () => {
                              setSecret(
                                await platformApi.send<IssuedInvitation>(
                                  "POST",
                                  `/restaurants/${i.tenantId}/invitations`,
                                  {
                                    locationId: i.locationId,
                                    email: i.email,
                                  },
                                ),
                              );
                            })
                          }
                        >
                          {ta("reissue")}
                        </Button>
                      )}
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
          <Pagination
            page={data.page}
            pageSize={data.pageSize}
            total={data.total}
            onPage={setPage}
          />
        </>
      )}
    </>
  );
}
