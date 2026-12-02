"use client";
/** Restaurant list: server-side search, filters, sorting and pagination (state in the URL, shareable). */
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Suspense, useMemo } from "react";
import {
  Banner,
  Button,
  DataTable,
  EmptyState,
  PageHeader,
  Pagination,
  Select,
  Spinner,
  StatusBadge,
  TextInput,
  td,
  th,
} from "../../../components/ui";
import { formatDate, shortId } from "../../../lib/format";
import { useSession } from "../../../lib/session";
import type { RestaurantPage } from "../../../lib/types";
import { useApiGet } from "../../../lib/useApi";
import { field } from "../../../lib/forms";

const PAGE_SIZE = 20;

function RestaurantList() {
  const t = useTranslations("restaurants");
  const tc = useTranslations("common");
  const tp = useTranslations("plans");
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { can } = useSession();
  const q = params.get("q") ?? "";
  const status = params.get("status") ?? "";
  const plan = params.get("plan") ?? "";
  const sort = params.get("sort") ?? "created_desc";
  const page = Math.max(1, Number(params.get("page") ?? "1") || 1);

  const apiPath = useMemo(() => {
    const s = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), sort });
    if (q) s.set("q", q);
    if (status) s.set("status", status);
    if (plan) s.set("plan", plan);
    return `/restaurants?${s.toString()}`;
  }, [q, status, plan, sort, page]);
  const { data, error, loading } = useApiGet<RestaurantPage>(apiPath);

  const update = (changes: Record<string, string>) => {
    const s = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(changes)) {
      if (v) s.set(k, v);
      else s.delete(k);
    }
    if (!("page" in changes)) s.delete("page");
    router.replace(`${pathname}?${s.toString()}`);
  };

  return (
    <>
      <PageHeader
        title={t("title")}
        subtitle={data ? t("count", { total: data.total }) : undefined}
        actions={
          can("restaurants.create") && (
            <Link
              href="/restaurants/new"
              className="inline-flex h-9 items-center rounded-md bg-accent px-4 text-[14px] font-medium text-white hover:bg-accent-hover"
            >
              {t("new")}
            </Link>
          )
        }
      />
      <form
        role="search"
        className="mb-3 grid gap-2 rounded-lg border border-line bg-panel p-3 sm:grid-cols-2 lg:grid-cols-[1fr_10rem_10rem_12rem_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          update({ q: field(new FormData(e.currentTarget), "q").trim() });
        }}
      >
        <label className="sr-only" htmlFor="restaurant-search">
          {t("search")}
        </label>
        <TextInput
          id="restaurant-search"
          name="q"
          defaultValue={q}
          key={q}
          placeholder={t("searchPlaceholder")}
          maxLength={100}
        />
        <label className="sr-only" htmlFor="status-filter">
          {t("statusFilter")}
        </label>
        <Select
          id="status-filter"
          value={status}
          onChange={(e) => update({ status: e.target.value })}
        >
          <option value="">{t("allStatuses")}</option>
          {(["active", "suspended", "closed"] as const).map((s) => (
            <option key={s} value={s}>
              {tc(`restaurantStatus.${s}`)}
            </option>
          ))}
        </Select>
        <label className="sr-only" htmlFor="plan-filter">
          {t("planFilter")}
        </label>
        <Select id="plan-filter" value={plan} onChange={(e) => update({ plan: e.target.value })}>
          <option value="">{t("allPlans")}</option>
          <option value="basic">{tp("names.basic")}</option>
          <option value="standard">{tp("names.standard")}</option>
        </Select>
        <label className="sr-only" htmlFor="sort">
          {t("sort")}
        </label>
        <Select id="sort" value={sort} onChange={(e) => update({ sort: e.target.value })}>
          {(["created_desc", "created_asc", "name_asc", "name_desc"] as const).map((s) => (
            <option key={s} value={s}>
              {t(`sorts.${s}`)}
            </option>
          ))}
        </Select>
        <Button type="submit" variant="primary">
          {tc("search")}
        </Button>
      </form>

      {error && <Banner>{tc("loadFailed")}</Banner>}
      {loading && !data && <Spinner label={tc("loading")} />}
      {data && data.restaurants.length === 0 && (
        <EmptyState title={q || status || plan ? t("noResults") : t("empty")}>
          {!q && !status && !plan && can("restaurants.create") && (
            <Link href="/restaurants/new" className="text-accent underline">
              {t("new")}
            </Link>
          )}
        </EmptyState>
      )}
      {data && data.restaurants.length > 0 && (
        <>
          <DataTable label={t("title")}>
            <thead>
              <tr>
                <th className={th}>{t("name")}</th>
                <th className={th}>{t("status")}</th>
                <th className={th}>{t("branches")}</th>
                <th className={th}>{t("plans")}</th>
                <th className={th}>{t("onboarding")}</th>
                <th className={th}>{t("created")}</th>
              </tr>
            </thead>
            <tbody>
              {data.restaurants.map((r) => (
                <tr key={r.id} className="hover:bg-canvas">
                  <td className={td}>
                    <Link
                      href={`/restaurants/${r.id}`}
                      className="font-medium text-accent underline-offset-2 hover:underline"
                    >
                      {r.name}
                    </Link>
                    <span className="block font-mono text-[11px] text-muted">{shortId(r.id)}</span>
                    {r.legalName && (
                      <span className="block text-[12px] text-muted">{r.legalName}</span>
                    )}
                  </td>
                  <td className={td}>
                    <StatusBadge status={r.status} />
                  </td>
                  <td className={`${td} tabular-nums`}>{r.branches.length}</td>
                  <td className={td}>
                    <div className="flex flex-wrap gap-1">
                      {r.branches.map((b) => (
                        <span key={b.id} className="text-[12px] text-ink-2">
                          {b.plan ? tp(`names.${b.plan}`) : t("noPlan")}
                          {b.subscriptionStatus && b.subscriptionStatus !== "active" && (
                            <span className="ml-1">
                              <StatusBadge status={b.subscriptionStatus} />
                            </span>
                          )}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className={`${td} text-[12px]`}>
                    {r.owners.active > 0
                      ? t("ownersActive", { count: r.owners.active })
                      : r.pendingInvitations > 0
                        ? t("invitationPending")
                        : t("noOwner")}
                    {r.owners.disabled > 0 && (
                      <span className="block text-danger">
                        {t("ownersDisabled", { count: r.owners.disabled })}
                      </span>
                    )}
                  </td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(r.createdAt, locale)}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
          <Pagination
            page={data.page}
            pageSize={data.pageSize}
            total={data.total}
            onPage={(p) => {
              update({ page: String(p) });
            }}
          />
        </>
      )}
    </>
  );
}

export default function RestaurantsPage() {
  return (
    <Suspense>
      <RestaurantList />
    </Suspense>
  );
}
