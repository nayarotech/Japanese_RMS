"use client";
/** Restaurant detail: overview/profile, branches & subscriptions, owner accounts & invitations, history. */
import Link from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense, useState } from "react";
import {
  Banner,
  Button,
  EmptyState,
  PageHeader,
  Pagination,
  Spinner,
  StatusBadge,
} from "../../../../components/ui";
import { ConfirmDialog } from "../../../../features/ConfirmDialog";
import { AuditTable } from "../../../../features/AuditTable";
import { Accounts } from "../../../../features/restaurant/Accounts";
import { Branches } from "../../../../features/restaurant/Branches";
import { Overview } from "../../../../features/restaurant/Overview";
import { platformApi } from "../../../../lib/api";
import { useSession } from "../../../../lib/session";
import type { AuditPage, RestaurantDetail } from "../../../../lib/types";
import { useApiGet } from "../../../../lib/useApi";

const TABS = ["overview", "branches", "accounts", "history"] as const;
type Tab = (typeof TABS)[number];

function History({ tenantId }: { tenantId: string }) {
  const t = useTranslations("audit");
  const tc = useTranslations("common");
  const [page, setPage] = useState(1);
  const { data, error, loading } = useApiGet<AuditPage>(
    `/audit?tenantId=${tenantId}&page=${String(page)}&pageSize=25`,
  );
  if (error) return <Banner>{tc("loadFailed")}</Banner>;
  if (loading && !data) return <Spinner label={tc("loading")} />;
  if (!data || data.events.length === 0) return <EmptyState title={t("empty")} />;
  return (
    <>
      <AuditTable events={data.events} showRestaurant={false} />
      <Pagination
        page={data.page}
        pageSize={data.pageSize}
        hasMore={data.hasMore}
        onPage={setPage}
      />
    </>
  );
}

function Detail() {
  const t = useTranslations("detail");
  const tc = useTranslations("common");
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { can } = useSession();
  const tab: Tab = (TABS as readonly string[]).includes(params.get("tab") ?? "")
    ? (params.get("tab") as Tab)
    : "overview";
  const { data, error, loading, reload } = useApiGet<RestaurantDetail>(`/restaurants/${id}`);
  const [lifecycle, setLifecycle] = useState<"suspend" | "reactivate" | null>(null);

  if (error)
    return (
      <>
        <PageHeader title={t("title")} />
        <Banner>{error.status === 404 ? t("notFound") : tc("loadFailed")}</Banner>
        <Link href="/restaurants" className="mt-3 inline-block text-accent underline">
          {t("backToList")}
        </Link>
      </>
    );
  if (loading && !data) return <Spinner label={tc("loading")} />;
  if (!data) return null;

  return (
    <>
      <nav aria-label={tc("breadcrumb")} className="mb-2 text-[12px] text-muted">
        <Link href="/restaurants" className="underline">
          {t("backToList")}
        </Link>
      </nav>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            <span data-testid="restaurant-name">{data.name}</span>
            <StatusBadge status={data.status} />
          </span>
        }
        subtitle={<span className="font-mono text-[12px]">{data.id}</span>}
        actions={
          can("restaurants.suspend") && (
            <>
              {data.status === "active" && (
                <Button
                  variant="danger"
                  onClick={() => {
                    setLifecycle("suspend");
                  }}
                >
                  {t("suspend")}
                </Button>
              )}
              {data.status === "suspended" && (
                <Button
                  variant="primary"
                  onClick={() => {
                    setLifecycle("reactivate");
                  }}
                >
                  {t("reactivate")}
                </Button>
              )}
            </>
          )
        }
      />
      {data.status === "suspended" && (
        <div className="mb-4">
          <Banner tone="warn">
            {t("suspendedBanner", { reason: data.suspendedReason ?? "—" })}
          </Banner>
        </div>
      )}
      <div
        role="tablist"
        aria-label={t("sections")}
        className="mb-4 flex gap-1 overflow-x-auto border-b border-line"
      >
        {TABS.map((k) => (
          <button
            key={k}
            role="tab"
            type="button"
            aria-selected={tab === k}
            className={`-mb-px border-b-2 px-3 py-2 text-[14px] whitespace-nowrap ${
              tab === k
                ? "border-accent font-semibold text-accent"
                : "border-transparent text-muted hover:text-ink"
            }`}
            onClick={() => {
              router.replace(`${pathname}?tab=${k}`);
            }}
          >
            {t(`tabs.${k}`)}
          </button>
        ))}
      </div>
      <div role="tabpanel">
        {tab === "overview" && <Overview r={data} reload={reload} />}
        {tab === "branches" && <Branches r={data} reload={reload} />}
        {tab === "accounts" && <Accounts r={data} reload={reload} />}
        {tab === "history" && <History tenantId={data.id} />}
      </div>
      <ConfirmDialog
        open={lifecycle !== null}
        title={lifecycle === "reactivate" ? t("reactivateTitle") : t("suspendTitle")}
        description={lifecycle === "reactivate" ? t("reactivateExplain") : t("suspendExplain")}
        confirmLabel={lifecycle === "reactivate" ? t("reactivate") : t("suspend")}
        danger={lifecycle === "suspend"}
        confirmText={lifecycle === "suspend" ? data.name : undefined}
        onClose={() => {
          setLifecycle(null);
        }}
        onConfirm={async ({ reason, typed }) => {
          await platformApi.send(
            "POST",
            `/restaurants/${data.id}/${lifecycle === "reactivate" ? "reactivate" : "suspend"}`,
            lifecycle === "reactivate" ? { reason } : { reason, confirmName: typed },
          );
          await reload();
        }}
      />
    </>
  );
}

export default function RestaurantDetailPage() {
  return (
    <Suspense>
      <Detail />
    </Suspense>
  );
}
