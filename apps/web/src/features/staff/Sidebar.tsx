"use client";
/**
 * Dark left navigation from the Figma design. Items are shown only if the role has the permission and the plan
 * includes the feature. (Convenience only: the API enforces both on every request.)
 */
import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useStaff } from "./StaffProvider";

const ITEMS: readonly {
  href: string;
  icon: string;
  label: string;
  permission: string;
  feature?: string;
}[] = [
  { href: "/tables", icon: "tables", label: "tables", permission: "tables.view" },
  { href: "/kitchen", icon: "kitchen", label: "kitchen", permission: "kitchen.view" },
  { href: "/floor", icon: "order", label: "floor", permission: "floor.view" },
  {
    href: "/online",
    icon: "online",
    label: "online",
    permission: "online_orders.view",
    feature: "online_ordering",
  },
  { href: "/admin/menu", icon: "menu", label: "menu", permission: "menu.manage" },
  { href: "/admin/menus", icon: "schedule", label: "menus", permission: "menu.manage" },
  {
    href: "/admin/storefront",
    icon: "settings",
    label: "storefront",
    permission: "storefront.manage",
  },
  { href: "/admin/tables", icon: "table-qr", label: "tableQr", permission: "tables.manage" },
  { href: "/admin/staff", icon: "staff", label: "staff", permission: "staff.manage" },
  { href: "/admin/settings", icon: "settings", label: "settings", permission: "settings.view" },
];

export function Sidebar() {
  const t = useTranslations("nav");
  const pathname = usePathname();
  const { me, can, hasFeature, logout } = useStaff();
  return (
    <nav
      aria-label={t("main")}
      className="no-print flex w-[88px] shrink-0 flex-col items-center overflow-y-auto bg-ink py-4"
    >
      <div
        className="mb-5 flex size-12 items-center justify-center rounded-[12px] bg-brand text-[20px] font-bold text-white"
        aria-label={me.brand.displayName}
      >
        {me.brand.shortMark}
      </div>
      {/* The session is bound to ONE branch: always show which (switching = sign out, choose at sign in). */}
      <p
        className="-mt-3 mb-4 line-clamp-2 w-20 text-center text-[10px] leading-tight text-nav-muted"
        title={t("branch", { name: me.location.name })}
        data-testid="current-branch"
      >
        {me.location.name}
      </p>
      <ul className="flex w-full flex-col items-center gap-1.5">
        {ITEMS.filter((i) => can(i.permission) && (!i.feature || hasFeature(i.feature))).map(
          (i) => {
            const active =
              pathname === i.href ||
              pathname.startsWith(`${i.href}/`) ||
              (i.href === "/tables" &&
                (pathname.startsWith("/pos") || pathname.startsWith("/checkout")));
            return (
              <li key={i.href} className="w-[72px]">
                <Link
                  href={i.href}
                  aria-current={active ? "page" : undefined}
                  className={`flex h-16 flex-col items-center justify-center gap-1 rounded-[12px] px-1 text-center text-[11px] leading-tight font-medium ${active ? "bg-brand text-white" : "text-nav-muted hover:text-white"}`}
                >
                  <span
                    className="nav-icon"
                    style={{ maskImage: `url(/icons/${i.icon}.svg)` }}
                    aria-hidden
                  />
                  {t(i.label)}
                </Link>
              </li>
            );
          },
        )}
      </ul>
      <button
        type="button"
        onClick={() => void logout()}
        className="mt-auto flex h-16 w-[72px] flex-col items-center justify-center gap-1 rounded-[12px] px-1 text-center text-[11px] leading-tight font-medium text-nav-muted hover:text-white"
      >
        <span className="nav-icon" style={{ maskImage: "url(/icons/settings.svg)" }} aria-hidden />
        {t("logout")}
      </button>
    </nav>
  );
}
