"use client";
/** Plan catalogue (read-only; shipped by migration). Plans are assigned per branch on the restaurant page. */
import { useTranslations } from "next-intl";
import { Badge, Banner, PageHeader, Panel, Spinner } from "../../../components/ui";
import { FEATURE_KEYS } from "../../../lib/format";
import type { Plan } from "../../../lib/types";
import { useApiGet } from "../../../lib/useApi";

export default function PlansPage() {
  const t = useTranslations("plans");
  const tf = useTranslations("features");
  const tc = useTranslations("common");
  const { data, error, loading } = useApiGet<{ plans: Plan[] }>("/plans");
  return (
    <>
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      {error && <Banner>{tc("loadFailed")}</Banner>}
      {loading && !data && <Spinner label={tc("loading")} />}
      {data && (
        <div className="grid gap-4 md:grid-cols-2">
          {data.plans.map((p) => (
            <Panel
              key={p.code}
              title={t(`names.${p.code}`)}
              description={`${p.code} · v${String(p.version)}`}
            >
              <p className="mb-3 text-[13px] text-ink-2">{t(`summary.${p.code}`)}</p>
              <ul className="space-y-1">
                {FEATURE_KEYS.map((f) => (
                  <li key={f} className="flex items-center justify-between text-[13px]">
                    <span>{tf(f)}</span>
                    {p.features.includes(f) ? (
                      <Badge tone="ok">{t("included")}</Badge>
                    ) : (
                      <Badge>{t("notIncluded")}</Badge>
                    )}
                  </li>
                ))}
              </ul>
            </Panel>
          ))}
        </div>
      )}
      <p className="mt-4 text-[12px] text-muted">{t("noPremium")}</p>
      <p className="mt-1 text-[12px] text-muted">{t("howToChange")}</p>
    </>
  );
}
