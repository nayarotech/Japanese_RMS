import type { ReactNode } from "react";

/** Section kicker: index number + label, like the slip number on an order ticket. */
export function Kicker({ index, children }: { index?: string | undefined; children: ReactNode }) {
  return (
    <p className="t-kicker flex items-center gap-3">
      {index ? <span className="t-num tracking-normal">{index}</span> : null}
      {index ? <span aria-hidden="true" className="h-px w-8 bg-current opacity-60" /> : null}
      <span>{children}</span>
    </p>
  );
}

export function SectionHeading({
  index,
  kicker,
  title,
  lead,
  align = "left",
  id,
  className = "",
}: {
  index?: string;
  kicker: string;
  title: string;
  lead?: string;
  align?: "left" | "center";
  id?: string;
  className?: string;
}) {
  const center = align === "center";
  return (
    <div
      className={`${center ? "mx-auto text-center [&_.t-kicker]:justify-center" : ""} max-w-3xl ${className}`}
    >
      <Kicker index={index}>{kicker}</Kicker>
      <h2 id={id} className="t-h2 mt-5">
        {title}
      </h2>
      {lead ? <p className={`t-lead mt-5 ${center ? "mx-auto" : ""} max-w-2xl`}>{lead}</p> : null}
    </div>
  );
}
