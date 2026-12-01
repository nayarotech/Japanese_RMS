import { FinalCta } from "@/components/FinalCta";
import { Journey } from "@/components/home/Journey";
import { Steps } from "@/components/home/Steps";
import { PageHeader } from "@/components/PageHeader";
import { SectionHeading } from "@/components/Section";
import { getDictionary } from "@/content";
import type { Locale } from "@/lib/site";

export function HowView({ locale }: { locale: Locale }) {
  const t = getDictionary(locale);
  const h = t.howPage;
  return (
    <>
      <PageHeader kicker={t.start.kicker} title={h.title} lead={h.lead} />
      <Steps t={t} index="01" />

      <section aria-labelledby="day-title" className="section bg-canvas">
        <div className="wrap">
          <SectionHeading
            index="02"
            kicker={h.dayKicker}
            title={h.dayTitle}
            lead={h.dayLead}
            id="day-title"
          />
          <ol className="mt-16 grid gap-5 md:grid-cols-2 lg:grid-cols-4">
            {h.day.map((d, i) => (
              <li
                key={d.time}
                className="flex flex-col rounded-[20px] bg-white p-7 shadow-[0_0_0_1px_var(--color-line)]"
              >
                <p className="flex items-center gap-2 text-[13px] font-bold text-brand">
                  <span className="t-num">{String(i + 1).padStart(2, "0")}</span>
                  <span aria-hidden="true" className="h-px w-5 bg-current opacity-60" />
                  {d.time}
                </p>
                <h3 className="t-h3 mt-4">{d.title}</h3>
                <ul className="mt-5 grid gap-3 border-t border-line-soft pt-5">
                  {d.points.map((p) => (
                    <li key={p} className="text-[14.5px] leading-[1.85] text-ink-2">
                      {p}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <Journey locale={locale} t={t} index="03" />
      <FinalCta locale={locale} t={t} />
    </>
  );
}
