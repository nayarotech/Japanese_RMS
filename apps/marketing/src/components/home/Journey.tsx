import type { Dictionary } from "@/content";
import { screens, type ScreenKey } from "@/content/screens";
import type { Locale } from "@/lib/site";
import { Tile } from "../Device";
import { SectionHeading } from "../Section";

const STEP_SCREENS: ScreenKey[] = [
  "journeyMenu",
  "journeyCart",
  "journeyPos",
  "journeyKitchen",
  "journeyFloor",
  "journeyCheckout",
];

/**
 * One order followed through six real screens (table A-3). Reads left to right in rows of three on desktop,
 * two on tablet, and as a numbered vertical sequence on phones.
 */
export function Journey({
  locale,
  t,
  index = "02",
}: {
  locale: Locale;
  t: Dictionary;
  index?: string;
}) {
  const j = t.journey;
  return (
    <section aria-labelledby="journey-title" className="on-night section bg-night text-white">
      <div className="wrap">
        <div className="flex flex-col justify-between gap-8 lg:flex-row lg:items-end">
          <SectionHeading
            index={index}
            kicker={j.kicker}
            title={j.title}
            lead={j.lead}
            id="journey-title"
          />
          <p className="flex shrink-0 items-center gap-2.5 text-[13px] font-medium text-night-text lg:mb-2">
            <span className="rounded-md bg-white px-2 py-0.5 text-[12px] font-bold text-ink">
              A-3
            </span>
            醤油ラーメン
            <span className="rounded-[5px] bg-brand px-1.5 text-[11.5px] font-bold leading-5 text-white">
              麺かため
            </span>
          </p>
        </div>

        <ol className="mt-16 grid gap-x-8 gap-y-16 sm:grid-cols-2 lg:mt-20 lg:grid-cols-3 lg:gap-y-20">
          {j.steps.map((step, i) => {
            const lastInRow = (i + 1) % 3 === 0;
            return (
              <li key={step.title} className="group">
                <div className="flex items-center gap-3">
                  <span className="t-num grid size-9 shrink-0 place-items-center rounded-full bg-brand text-[13px] font-bold">
                    {i + 1}
                  </span>
                  <span className="rounded-full border border-night-line px-2.5 text-[12px] font-medium leading-6 text-night-text">
                    {step.role}
                  </span>
                  {/* Rail to the next step (hidden at the end of a desktop row and on the last step). */}
                  <span
                    aria-hidden="true"
                    className={`ml-1 h-px flex-1 bg-gradient-to-r from-night-line to-transparent ${
                      i === j.steps.length - 1 ? "invisible" : lastInRow ? "lg:invisible" : ""
                    }`}
                  />
                </div>
                <Tile
                  screen={screens[STEP_SCREENS[i] ?? "journeyMenu"]}
                  locale={locale}
                  sizes="(min-width: 1024px) 370px, (min-width: 640px) 45vw, 90vw"
                  className="lift mt-6 max-w-[420px] shadow-[0_0_0_1px_rgb(255_255_255/0.08),0_30px_60px_-30px_rgb(0_0_0/0.8)]"
                />
                <h3 className="t-h3 mt-7">{step.title}</h3>
                <p className="mt-2 max-w-[24rem] text-[15px] leading-[1.9] text-night-text">
                  {step.body}
                </p>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
