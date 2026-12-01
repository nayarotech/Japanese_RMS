import Link from "next/link";
import type { Dictionary } from "@/content";
import { localePath, type Locale } from "@/lib/site";
import { Check, Dash } from "./Icons";

/**
 * Plan comparison. Only approved, implemented features appear; Premium shows nothing beyond Standard until FORRES
 * confirms its contents. Prices are not published (no approved customer prices): "contact us".
 * `detail="groups"` collapses each group to one row (home page); `"all"` lists every feature (pricing page).
 */
export function PlanTable({ t, detail }: { t: Dictionary; detail: "groups" | "all" }) {
  const p = t.pricing;
  const rows =
    detail === "all"
      ? p.groups.flatMap((g) => [
          { kind: "group" as const, label: g.name, values: [] as boolean[] },
          ...g.rows.map((r) => ({ kind: "row" as const, label: r.label, values: r.values })),
        ])
      : p.groups.map((g) => ({
          kind: "row" as const,
          label: g.name,
          values: [0, 1, 2].map((col) => g.rows.every((r) => r.values[col])),
        }));

  return (
    <>
      <PlanCards t={t} detail={detail} />
      <div className="hidden md:block">
        <table className="w-full border-separate border-spacing-0 text-left">
          <caption className="sr-only">{t.pricingPage.compareTitle}</caption>
          <thead>
            <tr>
              <th scope="col" className="w-[34%] pb-8 align-bottom">
                <span className="sr-only">{p.featureColumn}</span>
              </th>
              {p.plans.map((plan) => (
                <th key={plan.id} scope="col" className="w-[22%] px-4 pb-8 align-top font-normal">
                  <div className="border-t-2 border-ink pt-5">
                    <p className="text-[20px] font-bold leading-tight sm:text-[22px]">
                      {plan.name}
                    </p>
                    <p className="mt-3 min-h-[4.5em] text-[13.5px] leading-[1.75] text-ink-2">
                      {plan.summary}
                    </p>
                    <p className="mt-4 text-[12px] text-muted">{p.priceLabel}</p>
                    <p className="text-[15px] font-bold">{p.price}</p>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) =>
              row.kind === "group" ? (
                <tr key={`g-${row.label}`}>
                  <th
                    scope="colgroup"
                    colSpan={4}
                    className={`pb-3 text-[13px] font-bold tracking-[0.06em] text-brand ${i === 0 ? "pt-2" : "pt-10"}`}
                  >
                    {row.label}
                  </th>
                </tr>
              ) : (
                <tr key={row.label} className="group">
                  <th
                    scope="row"
                    className="border-b border-line py-4 pr-4 text-[14.5px] font-medium leading-[1.6]"
                  >
                    {row.label}
                  </th>
                  {row.values.map((v, col) => (
                    <td key={col} className="border-b border-line px-4 py-4">
                      {v ? (
                        <span className="inline-grid size-6 place-items-center rounded-full bg-ink text-white">
                          <Check className="size-3.5" />
                          <span className="sr-only">{t.common.included}</span>
                        </span>
                      ) : (
                        <span className="inline-grid size-6 place-items-center text-muted">
                          <Dash />
                          <span className="sr-only">{t.common.notIncluded}</span>
                        </span>
                      )}
                    </td>
                  ))}
                </tr>
              ),
            )}
            <tr>
              <td colSpan={3} />
              <td className="px-4 py-4 align-top text-[12.5px] leading-[1.7] text-muted">
                {p.premiumExtra}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Phones: one card per plan, listing what it includes. Same data as the table. */
function PlanCards({ t, detail }: { t: Dictionary; detail: "groups" | "all" }) {
  const p = t.pricing;
  return (
    <ol className="grid gap-4 md:hidden">
      {p.plans.map((plan, col) => (
        <li key={plan.id} className="rounded-[16px] border border-line bg-white p-6">
          <h3 className="text-[20px] font-bold leading-tight">{plan.name}</h3>
          <p className="mt-2 text-[14px] leading-[1.8] text-ink-2">{plan.summary}</p>
          <p className="mt-4 flex items-baseline justify-between border-y border-line-soft py-3 text-[13px]">
            <span className="text-muted">{p.priceLabel}</span>
            <span className="font-bold">{p.price}</span>
          </p>
          <ul className="mt-4 grid gap-2.5">
            {(detail === "all"
              ? p.groups.flatMap((g) =>
                  g.rows.map((r) => ({ label: r.label, on: r.values[col] === true })),
                )
              : p.groups.map((g) => ({ label: g.name, on: g.rows.every((r) => r.values[col]) }))
            ).map((row) => (
              <li
                key={row.label}
                className={`flex items-start gap-3 text-[14px] leading-[1.6] ${row.on ? "text-ink" : "text-muted"}`}
              >
                {row.on ? (
                  <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-ink text-white">
                    <Check className="size-3" />
                  </span>
                ) : (
                  <span className="mt-0.5 grid size-5 shrink-0 place-items-center">
                    <Dash />
                  </span>
                )}
                <span>
                  {row.label}
                  <span className="sr-only">
                    : {row.on ? t.common.included : t.common.notIncluded}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          {plan.id === "premium" ? (
            <p className="mt-4 text-[12.5px] leading-[1.7] text-muted">{p.premiumExtra}</p>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

export function PricingSection({
  locale,
  t,
  index = "05",
}: {
  locale: Locale;
  t: Dictionary;
  index?: string;
}) {
  const p = t.pricing;
  return (
    <section aria-labelledby="pricing-title" className="section bg-canvas">
      <div className="wrap">
        <div className="grid gap-10 lg:grid-cols-12 lg:items-end">
          <div className="lg:col-span-7">
            <p className="t-kicker flex items-center gap-3">
              <span className="t-num tracking-normal">{index}</span>
              <span aria-hidden="true" className="h-px w-8 bg-current opacity-60" />
              {p.kicker}
            </p>
            <h2 id="pricing-title" className="t-h2 mt-5">
              {p.title}
            </h2>
            <p className="t-lead mt-5 max-w-2xl">{p.lead}</p>
          </div>
          <div className="flex gap-3 lg:col-span-5 lg:justify-end">
            <Link href={localePath(locale, "/pricing")} className="btn btn-secondary">
              {t.common.seePricing}
            </Link>
          </div>
        </div>
        <div className="mt-14 md:rounded-[20px] md:bg-white md:p-10 md:shadow-[0_0_0_1px_var(--color-line)]">
          <PlanTable t={t} detail="groups" />
        </div>
        <ul className="mt-8 grid gap-2 text-[13px] leading-[1.8] text-muted md:grid-cols-3 md:gap-6">
          {p.notes.map((n) => (
            <li key={n} className="flex gap-2">
              <span aria-hidden="true">※</span>
              {n}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
