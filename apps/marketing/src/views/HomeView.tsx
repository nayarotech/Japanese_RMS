import { FaqList } from "@/components/Faq";
import { FinalCta } from "@/components/FinalCta";
import { HomeFeatures } from "@/components/home/Features";
import { Hero } from "@/components/home/Hero";
import { Journey } from "@/components/home/Journey";
import { Problems } from "@/components/home/Problems";
import { Roles } from "@/components/home/Roles";
import { Steps } from "@/components/home/Steps";
import { PricingSection } from "@/components/PlanTable";
import { SectionHeading } from "@/components/Section";
import { getDictionary } from "@/content";
import type { Locale } from "@/lib/site";

export function HomeView({ locale }: { locale: Locale }) {
  const t = getDictionary(locale);
  return (
    <>
      <Hero locale={locale} t={t} />
      <Problems t={t} />
      <Journey locale={locale} t={t} index="02" />
      <HomeFeatures locale={locale} t={t} index="03" />
      <Roles locale={locale} t={t} index="04" />
      <PricingSection locale={locale} t={t} index="05" />
      <Steps t={t} index="06" />
      <section id="faq" aria-labelledby="faq-title" className="section bg-canvas">
        <div className="wrap grid gap-12 lg:grid-cols-12 lg:gap-8">
          <div className="lg:col-span-4">
            <SectionHeading index="07" kicker={t.faq.kicker} title={t.faq.title} id="faq-title" />
          </div>
          <div className="lg:col-span-8">
            <FaqList items={t.faq.items} />
          </div>
        </div>
      </section>
      <FinalCta locale={locale} t={t} />
    </>
  );
}
