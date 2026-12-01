import Link from "next/link";
import { BRAND } from "@/lib/site";

/**
 * TEMPORARY wordmark (pending FORRES approval): the RMS brand tile (short mark in a red rounded square, exactly how
 * the product renders a brand's `shortMark`) next to the product name. Replace with the approved logo files.
 */
export function LogoMark({ size = 32, className = "" }: { size?: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-grid shrink-0 place-items-center rounded-[9px] bg-brand font-bold text-white ${className}`}
      style={{ width: size, height: size, fontSize: size * 0.53, lineHeight: 1 }}
    >
      飲
    </span>
  );
}

export function Logo({
  href,
  label,
  tone = "dark",
}: {
  href: string;
  label: string;
  tone?: "dark" | "light";
}) {
  return (
    <Link
      href={href}
      className={`group inline-flex items-center gap-2.5 rounded-md ${tone === "light" ? "text-white" : "text-ink"}`}
    >
      <LogoMark />
      <span className="text-[19px] font-semibold leading-none tracking-[-0.01em]">
        {BRAND.name}
      </span>
      <span className="sr-only"> {label}</span>
    </Link>
  );
}
