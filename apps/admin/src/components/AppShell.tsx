"use client";
/**
 * Console frame: sidebar navigation (collapsible drawer on small screens), operator identity and sign-out.
 * Navigation is filtered by permission for clarity only; the API enforces every permission itself.
 */
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useState } from "react";
import { useSession } from "../lib/session";
import { LangToggle } from "./LangToggle";
import { Badge } from "./ui";

const NAV = [
  { href: "/", key: "dashboard", permission: "platform.view" },
  { href: "/restaurants", key: "restaurants", permission: "platform.view" },
  { href: "/plans", key: "plans", permission: "platform.view" },
  { href: "/invitations", key: "invitations", permission: "platform.view" },
  { href: "/audit", key: "audit", permission: "platform.view" },
] as const;

function isActive(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

export function AppShell({ children }: { children: ReactNode }) {
  const t = useTranslations();
  const pathname = usePathname();
  const { operator, can, signOut } = useSession();
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  const nav = (
    <nav aria-label={t("nav.label")} className="flex flex-col gap-0.5 p-3">
      {NAV.filter((n) => can(n.permission)).map((n) => {
        const active = isActive(pathname, n.href);
        return (
          <Link
            key={n.href}
            href={n.href}
            aria-current={active ? "page" : undefined}
            className={`rounded-md px-3 py-2 text-[14px] ${
              active
                ? "bg-white/10 font-semibold text-white"
                : "text-sidebar-ink hover:bg-white/5 hover:text-white"
            }`}
          >
            {t(`nav.${n.key}`)}
          </Link>
        );
      })}
    </nav>
  );

  return (
    <div className="flex min-h-full">
      <aside className="hidden w-56 shrink-0 flex-col bg-sidebar md:flex">
        <div className="border-b border-white/10 px-5 py-4">
          <p className="text-[15px] font-semibold text-white">{t("app.name")}</p>
          <p className="text-[11px] text-sidebar-ink">{t("app.tagline")}</p>
        </div>
        {nav}
      </aside>

      {menuOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <button
            type="button"
            aria-label={t("nav.close")}
            className="absolute inset-0 bg-black/40"
            onClick={() => {
              setMenuOpen(false);
            }}
          />
          <aside id="mobile-nav" className="relative h-full w-64 bg-sidebar">
            <div className="border-b border-white/10 px-5 py-4 text-[15px] font-semibold text-white">
              {t("app.name")}
            </div>
            {nav}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-between gap-3 border-b border-line bg-panel px-4">
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="rounded-md border border-line px-2 py-1 text-[13px] md:hidden"
              aria-expanded={menuOpen}
              aria-controls="mobile-nav"
              onClick={() => {
                setMenuOpen(true);
              }}
            >
              {t("nav.menu")}
            </button>
            <span className="text-[13px] text-muted md:hidden">{t("app.name")}</span>
          </div>
          <div className="flex min-w-0 items-center gap-3">
            <div className="hidden min-w-0 text-right sm:block">
              <p className="truncate text-[13px] font-medium text-ink" data-testid="operator-name">
                {operator.displayName}
              </p>
              <p className="truncate text-[11px] text-muted">{operator.email}</p>
            </div>
            <Badge tone="accent">{t(`roles.${operator.role}`)}</Badge>
            <LangToggle className="text-ink-2" />
            <button
              type="button"
              className="rounded-md border border-line px-3 py-1.5 text-[13px] text-ink-2 hover:bg-canvas"
              onClick={() => void signOut()}
            >
              {t("auth.signOut")}
            </button>
          </div>
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 p-4 md:p-6">{children}</main>
      </div>
    </div>
  );
}
