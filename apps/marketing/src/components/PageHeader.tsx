import type { ReactNode } from "react";

/** Opening band for sub-pages: kicker, h1 and lead, with room for an index or actions underneath. */
export function PageHeader({
  kicker,
  title,
  lead,
  children,
}: {
  kicker?: string;
  title: string;
  lead?: string;
  children?: ReactNode;
}) {
  return (
    <section className="border-b border-line bg-white">
      <div className="wrap pb-14 pt-14 sm:pt-20 lg:pb-20 lg:pt-24">
        {kicker ? <p className="t-kicker enter">{kicker}</p> : null}
        <h1 className="t-display enter mt-4 max-w-[16em] !text-[clamp(2rem,1.4rem+2.6vw,3.5rem)]">
          {title}
        </h1>
        {lead ? <p className="t-lead enter mt-6 max-w-2xl">{lead}</p> : null}
        {children}
      </div>
    </section>
  );
}
