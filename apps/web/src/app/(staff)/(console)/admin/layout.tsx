"use client";
/**
 * "Manage" section: the setup screens as one row of tabs above each page. Tabs are permission-aware, and a page this
 * person may not use is not rendered at all (no flash of a form that would fail with 403: the API refuses it anyway).
 */
import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Banner } from "../../../../components/ui";
import { useStaff } from "../../../../features/staff/StaffProvider";
import { allowed, isWithin, manageTabFor, manageTabsFor } from "../../../../features/staff/nav";

export default function ManageLayout({ children }: { children: ReactNode }) {
  const t = useTranslations("nav");
  const tAll = useTranslations();
  const pathname = usePathname();
  const { can, hasFeature } = useStaff();
  const access = { can, hasFeature };
  const tabs = manageTabsFor(access);
  const current = manageTabFor(pathname);
  // The bare /admin entry renders its own redirect; every other page needs its tab's permission.
  const permitted = current === null || allowed(current, access);

  return (
    <>
      {tabs.length > 0 && (
        <nav
          aria-label={t("manageTabs")}
          className="no-print shrink-0 overflow-x-auto border-b border-line-2 bg-white px-4"
        >
          <ul className="flex min-w-max gap-1">
            {tabs.map((tab) => {
              const active = isWithin(pathname, tab.href);
              return (
                <li key={tab.href}>
                  <Link
                    href={tab.href}
                    aria-current={active ? "page" : undefined}
                    className={`flex h-12 items-center border-b-[3px] px-4 text-[14px] font-semibold whitespace-nowrap ${
                      active
                        ? "border-brand text-ink"
                        : "border-transparent text-muted hover:text-ink"
                    }`}
                  >
                    {t(tab.label)}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      )}
      {permitted ? (
        children
      ) : (
        // Same refusal as every other screen a role may not open (the page itself is never rendered).
        <section className="p-6">
          <Banner>{tAll("errors.forbidden")}</Banner>
        </section>
      )}
    </>
  );
}
