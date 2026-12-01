import { Plus } from "./Icons";

/** FAQ accordion on native <details>: keyboard and screen-reader support built in, works without JavaScript. */
export function FaqList({ items }: { items: { q: string; a: string }[] }) {
  return (
    <div className="faq border-t border-line">
      {items.map((item) => (
        <details key={item.q} className="group border-b border-line">
          <summary className="flex cursor-pointer items-start justify-between gap-6 py-6 text-[16px] font-bold leading-[1.7] transition-colors hover:text-brand sm:text-[17px]">
            <span className="flex gap-4">
              <span aria-hidden="true" className="t-num text-brand">
                Q
              </span>
              <span>{item.q}</span>
            </span>
            <span className="faq-icon mt-1 grid size-7 shrink-0 place-items-center rounded-full border border-line text-ink-2">
              <Plus className="size-3.5" />
            </span>
          </summary>
          <p className="max-w-3xl pb-7 pl-8 pr-12 text-[15px] leading-[2] text-ink-2">{item.a}</p>
        </details>
      ))}
    </div>
  );
}
