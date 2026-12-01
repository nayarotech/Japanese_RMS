import Link from "next/link";
import type { Dictionary } from "@/content";
import { localePath, type Locale } from "@/lib/site";
import { ArrowUpRight } from "./Icons";
import { Logo } from "./Logo";

/**
 * Footer. Company details (address, phone, registration) are intentionally absent until FORRES approves them;
 * see apps/marketing/README.md, "Pending approval".
 */
export function Footer({
  locale,
  t,
  loginUrl,
}: {
  locale: Locale;
  t: Dictionary;
  loginUrl: string;
}) {
  const f = t.footer;
  const L = (p: string) => localePath(locale, p);
  const cols = [
    {
      title: f.productTitle,
      links: [
        { href: L("/features"), label: t.nav.features },
        { href: L("/how-it-works"), label: t.nav.how },
        { href: L("/pricing"), label: t.nav.pricing },
        { href: `${L("/")}#faq`, label: f.faq },
      ],
    },
    {
      title: f.supportTitle,
      links: [
        { href: `${L("/contact")}?topic=demo`, label: t.common.demo },
        { href: L("/contact"), label: t.nav.contact },
        { href: loginUrl, label: t.common.login, external: true },
      ],
    },
    {
      title: f.legalTitle,
      links: [
        { href: L("/privacy"), label: f.privacy },
        { href: L("/terms"), label: f.terms },
        { href: L("/credits"), label: f.credits },
      ],
    },
  ];

  return (
    <footer className="border-t border-night-line bg-night text-night-text">
      <div className="wrap grid gap-12 py-16 lg:grid-cols-12 lg:py-20">
        <div className="lg:col-span-5">
          <Logo href={L("/")} label={locale === "ja" ? "トップページ" : "home"} tone="light" />
          <p className="mt-5 max-w-sm text-[14px] leading-[1.9]">{f.tagline}</p>
          <p className="mt-2 max-w-sm text-[13px] leading-[1.9] text-subtle">{f.provider}</p>
        </div>
        <nav aria-label="Footer" className="grid grid-cols-2 gap-10 sm:grid-cols-3 lg:col-span-7">
          {cols.map((c) => (
            <div key={c.title}>
              <p className="text-[12.5px] font-bold tracking-[0.06em] text-white">{c.title}</p>
              <ul className="mt-5 grid gap-3.5">
                {c.links.map((l) => (
                  <li key={l.href}>
                    {"external" in l ? (
                      <a
                        href={l.href}
                        className="inline-flex items-center gap-1.5 text-[14px] transition-colors hover:text-white"
                      >
                        {l.label}
                        <ArrowUpRight className="size-3.5" />
                      </a>
                    ) : (
                      <Link
                        href={l.href}
                        className="link-draw text-[14px] transition-colors hover:text-white"
                      >
                        {l.label}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>
      <div className="border-t border-night-line">
        <div className="wrap flex flex-col gap-3 py-6 text-[12px] text-subtle sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-center gap-5">
            <span>© {new Date().getFullYear()} insyokuten</span>
            <Link
              href={localePath(locale === "ja" ? "en" : "ja", "/")}
              hrefLang={locale === "ja" ? "en" : "ja"}
              className="transition-colors hover:text-white"
            >
              {t.common.switchLang}
            </Link>
          </p>
          <Link href={L("/credits")} className="transition-colors hover:text-white">
            {f.creditLine}
          </Link>
        </div>
      </div>
    </footer>
  );
}
