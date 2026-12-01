"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import type { Dictionary } from "@/content";
import { localePath, type Locale } from "@/lib/site";
import { ArrowRight, CloseIcon, LoginIcon, MenuIcon } from "./Icons";
import { Logo } from "./Logo";

/** Same page in the other language: "/pricing" <-> "/en/pricing". */
function alternatePath(pathname: string, locale: Locale): string {
  if (locale === "en") return pathname.replace(/^\/en(?=\/|$)/, "") || "/";
  return pathname === "/" ? "/en" : `/en${pathname}`;
}

export function Header({
  locale,
  t,
  loginUrl,
}: {
  locale: Locale;
  t: Pick<Dictionary, "nav" | "common">;
  loginUrl: string;
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Close the mobile menu on navigation and with Escape; lock background scroll while it is open.
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.documentElement.style.overflow = "";
    };
  }, [open]);

  const links = [
    { href: localePath(locale, "/features"), label: t.nav.features },
    { href: localePath(locale, "/how-it-works"), label: t.nav.how },
    { href: localePath(locale, "/pricing"), label: t.nav.pricing },
    { href: localePath(locale, "/contact"), label: t.nav.contact },
  ];
  const isActive = (href: string) => pathname === href;
  const home = localePath(locale, "/");
  const demo = `${localePath(locale, "/contact")}?topic=demo`;

  return (
    <>
      <header
        className={`sticky top-0 z-50 transition-[background-color,box-shadow] duration-200 ${
          scrolled || open
            ? "bg-white/90 shadow-[0_1px_0_var(--color-line)] backdrop-blur-md backdrop-saturate-150"
            : "bg-white/0"
        }`}
      >
        <a
          href="#main"
          className="sr-only rounded-md bg-ink px-4 py-2 text-sm font-bold text-white focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-60"
        >
          {t.common.skip}
        </a>
        <div className="wrap flex h-18 items-center gap-6">
          <Logo href={home} label={locale === "ja" ? "トップページ" : "home"} />

          <nav aria-label="Main" className="hidden lg:block xl:ml-6">
            <ul className="flex items-center gap-1">
              {links.map((l) => (
                <li key={l.href}>
                  <Link
                    href={l.href}
                    aria-current={isActive(l.href) ? "page" : undefined}
                    className={`whitespace-nowrap rounded-md px-2.5 py-2 text-[14.5px] font-medium transition-colors hover:text-ink xl:px-3 ${
                      isActive(l.href) ? "text-ink" : "text-ink-2"
                    }`}
                  >
                    <span
                      className={
                        isActive(l.href) ? "border-b-2 border-brand pb-1" : "link-draw pb-0.5"
                      }
                    >
                      {l.label}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </nav>

          <div className="ml-auto hidden items-center gap-2 lg:flex">
            <Link
              href={alternatePath(pathname, locale)}
              hrefLang={locale === "ja" ? "en" : "ja"}
              lang={locale === "ja" ? "en" : "ja"}
              className="hidden rounded-md px-3 py-2 text-[13px] font-medium text-muted transition-colors hover:text-ink xl:block"
            >
              {t.common.switchLang}
            </Link>
            <a
              href={loginUrl}
              className="inline-flex items-center gap-2 whitespace-nowrap rounded-md px-3 py-2 text-[14.5px] font-medium text-ink-2 transition-colors hover:text-ink"
            >
              <LoginIcon />
              {t.common.login}
            </a>
            <Link href={demo} className="btn btn-primary ml-2 min-h-11!">
              {t.common.demo}
              <ArrowRight className="btn-arrow size-4" />
            </Link>
          </div>

          <button
            type="button"
            className="ml-auto inline-grid size-11 place-items-center rounded-full border border-line bg-white text-ink lg:hidden"
            aria-expanded={open}
            aria-controls="mobile-menu"
            aria-label={open ? t.common.menuClose : t.common.menuOpen}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <CloseIcon /> : <MenuIcon />}
          </button>
        </div>
      </header>

      {/* Mobile menu: full-height sheet under the bar. Kept outside <header>: the header's backdrop-filter would
          make it the containing block for this fixed element. */}
      <div
        id="mobile-menu"
        hidden={!open}
        className="fixed inset-x-0 bottom-0 top-18 z-40 overflow-y-auto bg-white lg:hidden"
      >
        <nav
          aria-label="Mobile"
          className="wrap flex min-h-full flex-col pb-[max(24px,env(safe-area-inset-bottom))] pt-4"
        >
          <ul className="divide-y divide-line-soft border-y border-line-soft">
            {links.map((l) => (
              <li key={l.href}>
                <Link
                  href={l.href}
                  aria-current={isActive(l.href) ? "page" : undefined}
                  className="flex items-center justify-between py-5 text-[19px] font-bold"
                >
                  {l.label}
                  <ArrowRight className="size-4 text-subtle" />
                </Link>
              </li>
            ))}
          </ul>
          <div className="mt-auto grid gap-3 pt-10">
            <Link href={demo} className="btn btn-primary btn-lg w-full">
              {t.common.demo}
            </Link>
            <a href={loginUrl} className="btn btn-secondary btn-lg w-full">
              <LoginIcon />
              {t.common.login}
            </a>
            <Link
              href={alternatePath(pathname, locale)}
              hrefLang={locale === "ja" ? "en" : "ja"}
              className="mt-2 self-center py-2 text-sm font-medium text-muted"
            >
              {t.common.switchLang}
            </Link>
          </div>
        </nav>
      </div>
    </>
  );
}
