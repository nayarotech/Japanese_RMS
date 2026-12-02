"use client";
/** Operational overview. Every figure is a count returned by GET /dashboard; definitions are shown with each tile. */
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { AuditTable } from "../../features/AuditTable";
import { Banner, Button, EmptyState, PageHeader, Panel, Spinner } from "../../components/ui";
import { formatDateTime } from "../../lib/format";
import { useSession } from "../../lib/session";
import type { Dashboard } from "../../lib/types";
import { useApiGet } from "../../lib/useApi";

function Metric({
  label,
  value,
  definition,
  testId,
}: {
  label: string;
  value: number;
  definition: string;
  testId: string;
}) {
  return (
    <div className="rounded-lg border border-line bg-panel px-4 py-3" data-testid={testId}>
      <p className="text-[12px] font-medium text-muted">{label}</p>
      <p className="mt-1 text-[24px] font-semibold tabular-nums text-ink">
        {value.toLocaleString()}
      </p>
      <p className="mt-1 text-[11px] leading-snug text-muted">{definition}</p>
    </div>
  );
}

export default function DashboardPage() {
  const t = useTranslations("dashboard");
  const tc = useTranslations("common");
  const locale = useLocale();
  const { can } = useSession();
  const { data, error, loading, reload } = useApiGet<Dashboard>("/dashboard");

  return (
    <>
      <PageHeader
        title={t("title")}
        subtitle={data ? t("asOf", { at: formatDateTime(data.generatedAt, locale) }) : undefined}
        actions={
          <>
            <Button size="sm" onClick={() => void reload()}>
              {tc("refresh")}
            </Button>
            {can("restaurants.create") && (
              <Link
                href="/restaurants/new"
                className="inline-flex h-8 items-center rounded-md bg-accent px-3 text-[13px] font-medium text-white hover:bg-accent-hover"
              >
                {t("newRestaurant")}
              </Link>
            )}
          </>
        }
      />
      {error && <Banner>{tc("loadFailed")}</Banner>}
      {loading && !data && <Spinner label={tc("loading")} />}
      {data && (
        <div className="space-y-5">
          <section aria-labelledby="restaurants-metrics">
            <h2 id="restaurants-metrics" className="mb-2 text-[13px] font-semibold text-ink-2">
              {t("restaurantsSection")}
            </h2>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Metric
                testId="metric-restaurants-total"
                label={t("total")}
                value={data.restaurants.total}
                definition={t("def.total")}
              />
              <Metric
                testId="metric-restaurants-active"
                label={t("active")}
                value={data.restaurants.active}
                definition={t("def.active")}
              />
              <Metric
                testId="metric-restaurants-suspended"
                label={t("suspended")}
                value={data.restaurants.suspended}
                definition={t("def.suspended")}
              />
              <Metric
                testId="metric-invitations-pending"
                label={t("pendingInvitations")}
                value={data.invitations.pending}
                definition={t("def.pendingInvitations")}
              />
            </div>
          </section>
          <section aria-labelledby="branch-metrics">
            <h2 id="branch-metrics" className="mb-2 text-[13px] font-semibold text-ink-2">
              {t("branchesSection")}
            </h2>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Metric
                testId="metric-branches-total"
                label={t("branches")}
                value={data.branches.total}
                definition={t("def.branches")}
              />
              <Metric
                testId="metric-branches-basic"
                label={t("basic")}
                value={data.branches.byPlan["basic"] ?? 0}
                definition={t("def.byPlan")}
              />
              <Metric
                testId="metric-branches-standard"
                label={t("standard")}
                value={data.branches.byPlan["standard"] ?? 0}
                definition={t("def.byPlan")}
              />
              <Metric
                testId="metric-branches-sub-suspended"
                label={t("subscriptionSuspended")}
                value={data.branches.subscriptionSuspended}
                definition={t("def.subscriptionSuspended")}
              />
            </div>
            <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-[12px] text-muted">
              <li>
                {t("trial")}: <span className="font-semibold text-ink">{data.branches.trial}</span>
              </li>
              <li>
                {t("endingSoon")}:{" "}
                <span className="font-semibold text-ink">{data.branches.endingWithin30Days}</span>
              </li>
              <li>
                {t("endedNotRenewed")}:{" "}
                <span className="font-semibold text-ink">{data.branches.endedNotRenewed}</span>
              </li>
              <li>
                {t("withoutSubscription")}:{" "}
                <span className="font-semibold text-ink">{data.branches.withoutSubscription}</span>
              </li>
              <li>
                {t("expiredInvitations")}:{" "}
                <span className="font-semibold text-ink">{data.invitations.expired}</span>
              </li>
            </ul>
          </section>
          <Panel
            title={t("recentActivity")}
            actions={
              <Link href="/audit" className="text-[13px] text-accent underline">
                {t("allActivity")}
              </Link>
            }
          >
            {data.recentActivity.length === 0 ? (
              <EmptyState title={t("noActivity")} />
            ) : (
              <AuditTable events={data.recentActivity} />
            )}
          </Panel>
          <p className="text-[11px] text-muted">{t("noRevenue")}</p>
        </div>
      )}
    </>
  );
}
