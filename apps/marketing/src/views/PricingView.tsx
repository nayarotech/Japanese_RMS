import { FaqList } from "@/components/Faq";
import { FinalCta } from "@/components/FinalCta";
import { PageHeader } from "@/components/PageHeader";
import { PlanTable } from "@/components/PlanTable";
import { getDictionary } from "@/content";
import type { Locale } from "@/lib/site";

export function PricingView({ locale }: { locale: Locale }) {
  const t = getDictionary(locale);
  const p = t.pricing;
  const faqs = t.pricingPage.faqIndexes.map((i) => t.faq.items[i]).filter((x) => x !== undefined);

  return (
    <>
      <PageHeader kicker={p.kicker} title={p.title} lead={t.pricingPage.lead} />

      <section aria-labelledby="compare-title" className="section-tight bg-white">
        <div className="wrap">
          <h2 id="compare-title" className="sr-only">
            {t.pricingPage.compareTitle}
          </h2>
          <PlanTable t={t} detail="all" />

          <div className="mt-16 grid gap-6 lg:grid-cols-12">
            <ul className="grid gap-3 text-[14px] leading-[1.9] text-ink-2 lg:col-span-7">
              {p.notes.map((n) => (
                <li key={n} className="flex gap-2">
                  <span aria-hidden="true" className="text-muted">
                    ※
                  </span>
                  {n}
                </li>
              ))}
            </ul>
            <div className="rounded-[12px] border border-dashed border-line p-6 lg:col-span-5">
              <p className="text-[13px] font-bold tracking-[0.06em] text-muted">{p.futureTitle}</p>
              <ul className="mt-3 grid gap-2 text-[14px] leading-[1.8] text-ink-2">
                {p.future.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </section>

      <section aria-labelledby="pricing-faq" className="section-tight bg-canvas">
        <div className="wrap grid gap-10 lg:grid-cols-12">
          <h2 id="pricing-faq" className="t-h2 lg:col-span-4">
            {t.pricingPage.questionsTitle}
          </h2>
          <div className="lg:col-span-8">
            <FaqList items={faqs} />
          </div>
        </div>
      </section>

      <FinalCta locale={locale} t={t} />
    </>
  );
}
