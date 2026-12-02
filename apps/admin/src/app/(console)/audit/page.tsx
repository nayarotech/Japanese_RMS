"use client";
/** Platform audit history (append-only; there are no edit or delete controls anywhere). */
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense, useMemo, useState } from "react";
import { AuditTable, key } from "../../../features/AuditTable";
import {
  Banner,
  Button,
  EmptyState,
  Field,
  PageHeader,
  Pagination,
  Select,
  Spinner,
  TextInput,
} from "../../../components/ui";
import { jstStartOfDay } from "../../../lib/format";
import type { AuditPage } from "../../../lib/types";
import { useApiGet } from "../../../lib/useApi";
import { field } from "../../../lib/forms";

const ACTION_GROUPS = [
  "platform.restaurant",
  "platform.branch",
  "platform.subscription",
  "platform.invitation",
  "platform.password_reset",
  "platform.account",
  "platform.auth",
  "platform.operator",
  "platform.access_denied",
] as const;

interface Filters {
  tenantId: string;
  operator: string;
  action: string;
  outcome: string;
  from: string;
  to: string;
}

function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00+09:00`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString();
}

function AuditView() {
  const t = useTranslations("audit");
  const tc = useTranslations("common");
  const params = useSearchParams();
  const [filters, setFilters] = useState<Filters>({
    tenantId: params.get("tenantId") ?? "",
    operator: "",
    action: "",
    outcome: "",
    from: "",
    to: "",
  });
  const [page, setPage] = useState(1);
  const path = useMemo(() => {
    const s = new URLSearchParams({ page: String(page), pageSize: "50" });
    if (filters.tenantId) s.set("tenantId", filters.tenantId);
    if (filters.operator) s.set("operator", filters.operator);
    if (filters.action) s.set("action", filters.action);
    if (filters.outcome) s.set("outcome", filters.outcome);
    if (filters.from) s.set("from", jstStartOfDay(filters.from));
    if (filters.to) s.set("to", nextDay(filters.to));
    return `/audit?${s.toString()}`;
  }, [filters, page]);
  const { data, error, loading } = useApiGet<AuditPage>(path);

  return (
    <>
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      <form
        className="mb-3 grid gap-3 rounded-lg border border-line bg-panel p-3 sm:grid-cols-2 lg:grid-cols-6 lg:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          const d = new FormData(e.currentTarget);
          const v = (k: string) => field(d, k).trim();
          setFilters({
            tenantId: v("tenantId"),
            operator: v("operator"),
            action: v("action"),
            outcome: v("outcome"),
            from: v("from"),
            to: v("to"),
          });
          setPage(1);
        }}
      >
        <Field label={t("from")}>
          {({ id }) => <TextInput id={id} name="from" type="date" defaultValue={filters.from} />}
        </Field>
        <Field label={t("to")}>
          {({ id }) => <TextInput id={id} name="to" type="date" defaultValue={filters.to} />}
        </Field>
        <Field label={t("operatorEmail")}>
          {({ id }) => (
            <TextInput id={id} name="operator" defaultValue={filters.operator} maxLength={254} />
          )}
        </Field>
        <Field label={t("action")}>
          {({ id }) => (
            <Select id={id} name="action" defaultValue={filters.action}>
              <option value="">{t("allActions")}</option>
              {ACTION_GROUPS.map((a) => (
                <option key={a} value={a}>
                  {t(`groups.${key(a)}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t("outcome")}>
          {({ id }) => (
            <Select id={id} name="outcome" defaultValue={filters.outcome}>
              <option value="">{t("allOutcomes")}</option>
              <option value="success">{t("outcomes.success")}</option>
              <option value="denied">{t("outcomes.denied")}</option>
              <option value="failure">{t("outcomes.failure")}</option>
            </Select>
          )}
        </Field>
        <Field label={t("restaurantId")}>
          {({ id }) => (
            <TextInput
              id={id}
              name="tenantId"
              defaultValue={filters.tenantId}
              pattern="[0-9a-fA-F\-]{36}"
              spellCheck={false}
            />
          )}
        </Field>
        <div className="flex gap-2 lg:col-span-6">
          <Button type="submit" variant="primary">
            {t("apply")}
          </Button>
          <Button
            onClick={() => {
              setFilters({ tenantId: "", operator: "", action: "", outcome: "", from: "", to: "" });
              setPage(1);
            }}
          >
            {t("clear")}
          </Button>
        </div>
      </form>
      {error && <Banner>{tc("loadFailed")}</Banner>}
      {loading && !data && <Spinner label={tc("loading")} />}
      {data && data.events.length === 0 && <EmptyState title={t("empty")} />}
      {data && data.events.length > 0 && (
        <>
          <AuditTable events={data.events} />
          <Pagination
            page={data.page}
            pageSize={data.pageSize}
            hasMore={data.hasMore}
            onPage={setPage}
          />
        </>
      )}
    </>
  );
}

export default function AuditPageView() {
  return (
    <Suspense>
      <AuditView />
    </Suspense>
  );
}
