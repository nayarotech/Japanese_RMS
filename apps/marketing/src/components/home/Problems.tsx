import type { ReactNode } from "react";
import type { Dictionary } from "@/content";
import { SectionHeading } from "../Section";

/**
 * Five everyday problems and how the system handles each. The small fragments on the right are rebuilt in HTML from
 * the real RMS components (same labels, colours and shapes as the screenshots), so they stay sharp at any size.
 */
export function Problems({ t }: { t: Dictionary }) {
  const p = t.problems;
  const f = p.fragments;
  const fragments: ReactNode[] = [
    <Ticket key="note">
      <div className="flex items-baseline gap-3">
        <span className="t-num text-[13px] font-bold">×1</span>
        <div>
          <p className="text-[14px] font-medium">醤油ラーメン</p>
          <span className="mt-1 inline-block rounded-[5px] bg-brand-tint px-1.5 text-[12px] font-bold leading-5 text-brand-dark">
            {f.note}
          </span>
        </div>
      </div>
    </Ticket>,
    <Ticket key="ready">
      <div className="flex items-center justify-between gap-4">
        <span className="rounded-full bg-ok-tint px-2.5 text-[12px] font-bold leading-6 text-ok-strong">
          {f.ready}
        </span>
        <span className="rounded-[8px] border border-brand px-3 text-[12.5px] font-bold leading-7 text-brand">
          {f.done}
        </span>
      </div>
    </Ticket>,
    <div key="change" className="w-[190px] rounded-[12px] bg-brand-tint px-4 py-3">
      <p className="text-[11.5px] font-medium text-brand-dark">{f.changeLabel}</p>
      <p className="t-num text-[24px] font-bold leading-tight text-brand">{f.change}</p>
    </div>,
    <span
      key="reorder"
      className="inline-flex items-center gap-2 rounded-[12px] bg-ink px-4 text-[13.5px] font-bold leading-[44px] text-white"
    >
      <span aria-hidden="true" className="text-[17px] leading-none">
        ＋
      </span>
      {f.reorder}
    </span>,
    <div
      key="mode"
      className="grid w-[210px] grid-cols-2 rounded-[12px] bg-canvas p-1 text-center text-[12.5px] font-bold"
    >
      <span className="rounded-[9px] bg-white py-2 shadow-[0_1px_2px_rgb(0_0_0/0.08)]">
        {f.pickup}
      </span>
      <span className="py-2 text-muted">{f.delivery}</span>
    </div>,
  ];

  return (
    <section aria-labelledby="problems-title" className="section bg-white">
      <div className="wrap grid gap-12 lg:grid-cols-12 lg:gap-8">
        <div className="lg:col-span-4">
          <div className="lg:sticky lg:top-28">
            <SectionHeading
              index="01"
              kicker={p.kicker}
              title={p.title}
              lead={p.lead}
              id="problems-title"
            />
          </div>
        </div>
        <ol className="lg:col-span-8 lg:pl-6">
          {p.items.map((item, i) => (
            <li
              key={item.title}
              className="grid gap-5 border-t border-line py-9 first:border-t-0 first:pt-0 sm:grid-cols-[3.5rem_1fr] md:grid-cols-[3.5rem_1fr_220px] md:items-center lg:py-10"
            >
              <span className="t-num text-[15px] font-bold text-muted">
                {String(i + 1).padStart(2, "0")}
              </span>
              <div>
                <p className="text-[13.5px] text-muted">
                  <span className="mr-2 rounded-[4px] border border-line px-1.5 py-px text-[11.5px] font-medium">
                    {p.before}
                  </span>
                  <span className="line-through decoration-subtle/60">{item.problem}</span>
                </p>
                <h3 className="t-h3 mt-3">{item.title}</h3>
                <p className="mt-2 max-w-[30rem] text-[15px] leading-[1.9] text-ink-2">
                  {item.body}
                </p>
              </div>
              <div
                aria-hidden="true"
                className="sm:col-start-2 md:col-start-auto md:justify-self-end"
              >
                {fragments[i]}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function Ticket({ children }: { children: ReactNode }) {
  return (
    <div className="w-[210px] rounded-[12px] bg-white p-4 shadow-[0_0_0_1px_var(--color-line),0_14px_30px_-22px_rgb(16_20_23/0.5)]">
      {children}
    </div>
  );
}
