import type { Dictionary } from "@/content";
import { SectionHeading } from "../Section";

/** Onboarding as it works today: FORRES creates the account (no self-registration). */
export function Steps({
  t,
  index = "06",
  headingLevel = 2,
}: {
  t: Dictionary;
  index?: string;
  headingLevel?: 2 | 3;
}) {
  const s = t.start;
  return (
    <section aria-labelledby="start-title" className="section bg-white">
      <div className="wrap">
        <SectionHeading
          index={index}
          kicker={s.kicker}
          title={s.title}
          lead={s.lead}
          id="start-title"
        />
        <ol className="mt-16 grid gap-x-8 gap-y-0 md:grid-cols-2 lg:grid-cols-3">
          {s.steps.map((step, i) => (
            <li key={step.title} className="relative border-t border-line pb-12 pt-7">
              {/* The account-creation step is FORRES's; mark it so ownership is clear at a glance. */}
              <span
                aria-hidden="true"
                className={`absolute -top-px left-0 h-0.5 w-14 ${i === 2 || i === 3 ? "bg-ink" : "bg-brand"}`}
              />
              {/* Decorative numeral as generated content: the ordered list already conveys the order. */}
              <p
                aria-hidden="true"
                data-num={String(i + 1).padStart(2, "0")}
                className="t-num h-11 text-[44px] font-bold leading-none tracking-[-0.02em] text-line before:content-[attr(data-num)]"
              />
              {headingLevel === 2 ? (
                <h3 className="t-h3 mt-5">{step.title}</h3>
              ) : (
                <h4 className="t-h3 mt-5">{step.title}</h4>
              )}
              <p className="mt-2 max-w-[22rem] text-[15px] leading-[1.9] text-ink-2">{step.body}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
