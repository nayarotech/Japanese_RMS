import { FinalCta } from "@/components/FinalCta";
import {
  AdminBlock,
  FloorBlock,
  KitchenBlock,
  MenuBlock,
  OnlineBlock,
  PosBlock,
  QrBlock,
  ScheduleBlock,
} from "@/components/home/Features";
import { Journey } from "@/components/home/Journey";
import { PageHeader } from "@/components/PageHeader";
import { getDictionary } from "@/content";
import type { Locale } from "@/lib/site";

export function FeaturesView({ locale }: { locale: Locale }) {
  const t = getDictionary(locale);
  const f = t.features;
  const index = [
    { id: "pos", label: f.pos.tag },
    { id: "qr", label: f.qr.tag },
    { id: "kitchen", label: f.kitchen.tag },
    { id: "floor", label: f.floor.tag },
    { id: "menu", label: f.menu.tag },
    { id: "schedule", label: f.schedule.tag },
    { id: "online", label: f.online.tag },
    { id: "admin", label: f.admin.tag },
  ];
  const block = { locale, t, as: "h2" as const };

  return (
    <>
      <PageHeader
        kicker={t.featuresPage.kicker}
        title={t.featuresPage.title}
        lead={t.featuresPage.lead}
      >
        <nav aria-label={t.featuresPage.index} className="mt-12">
          <ol className="flex flex-wrap gap-2">
            {index.map((x, i) => (
              <li key={x.id}>
                <a
                  href={`#${x.id}`}
                  className="inline-flex items-center gap-2 rounded-full border border-line px-4 py-2 text-[13.5px] font-medium text-ink-2 transition-colors hover:border-ink hover:text-ink"
                >
                  <span className="t-num text-[12px] text-muted">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  {x.label}
                </a>
              </li>
            ))}
          </ol>
        </nav>
      </PageHeader>

      <section className="section bg-white">
        <div className="wrap">
          <PosBlock {...block} />
        </div>
      </section>
      <section className="section bg-canvas">
        <div className="wrap">
          <QrBlock {...block} />
        </div>
      </section>
      <section className="on-night section bg-night text-white">
        <div className="wrap">
          <KitchenBlock {...block} />
        </div>
      </section>
      <section className="section bg-white">
        <div className="wrap">
          <FloorBlock {...block} />
        </div>
      </section>
      <section className="section bg-canvas">
        <div className="wrap">
          <MenuBlock {...block} />
        </div>
      </section>
      <section className="section bg-white">
        <div className="wrap">
          <ScheduleBlock {...block} />
        </div>
      </section>
      <section className="section bg-canvas">
        <div className="wrap">
          <OnlineBlock {...block} />
        </div>
      </section>
      <section className="section bg-white">
        <div className="wrap">
          <AdminBlock {...block} />
        </div>
      </section>
      <Journey locale={locale} t={t} index="" />
      <FinalCta locale={locale} t={t} />
    </>
  );
}
