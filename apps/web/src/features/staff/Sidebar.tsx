"use client";
/**
 * Dark left navigation from the Figma design: the screens used during service, one "Manage" entry for the setup
 * screens (shown as tabs there), and the signed-in account at the bottom. Entries are shown only if the role has the
 * permission and the plan includes the feature (convenience only: the API enforces both on every request).
 *
 * Sized for a tablet in landscape: at most six 56 px tiles plus the account block fit in ~600 px, below the shortest
 * iPad landscape viewport with browser chrome.
 */
import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useStaff } from "./StaffProvider";
import { MANAGE_PREFIX, SERVICE_ENTRIES, allowed, isWithin, manageTabsFor } from "./nav";

const TILE =
  "flex h-14 w-[72px] flex-col items-center justify-center gap-0.5 rounded-[12px] px-1 text-center text-[11px] leading-tight font-medium";

function Tile({
  href,
  icon,
  label,
  active,
}: {
  href: string;
  icon: string;
  label: string;
  active: boolean;
}) {
  return (
    <li>
      <Link
        href={href}
        aria-current={active ? "page" : undefined}
        className={`${TILE} ${active ? "bg-brand text-white" : "text-nav-muted hover:text-white"}`}
      >
        <span className="nav-icon" style={{ maskImage: `url(/icons/${icon}.svg)` }} aria-hidden />
        {label}
      </Link>
    </li>
  );
}

export function Sidebar() {
  const t = useTranslations("nav");
  const tRole = useTranslations("staffRoles");
  const pathname = usePathname();
  const { me, can, hasFeature, logout } = useStaff();
  const access = { can, hasFeature };
  const manageTabs = manageTabsFor(access);
  return (
    <nav
      aria-label={t("main")}
      className="no-print flex w-[88px] shrink-0 flex-col items-center overflow-y-auto bg-ink py-3"
    >
      <div
        className="mb-3 flex size-11 shrink-0 items-center justify-center rounded-[12px] bg-brand text-[19px] font-bold text-white"
        aria-label={me.brand.displayName}
      >
        {me.brand.shortMark}
      </div>
      <ul className="flex flex-col items-center gap-1">
        {SERVICE_ENTRIES.filter((e) => allowed(e, access)).map((e) => (
          <Tile
            key={e.href}
            href={e.href}
            icon={e.icon}
            label={t(e.label)}
            active={
              isWithin(pathname, e.href) || (e.alsoActive ?? []).some((p) => isWithin(pathname, p))
            }
          />
        ))}
        {manageTabs.length > 0 && (
          // `/admin` opens the first Manage tab this person may use.
          <Tile
            href={MANAGE_PREFIX}
            icon="settings"
            label={t("manage")}
            active={isWithin(pathname, MANAGE_PREFIX)}
          />
        )}
      </ul>

      {/* Who is signed in, where. The session is bound to ONE branch (switching = sign out, choose at sign in). */}
      <div className="mt-auto flex w-[72px] shrink-0 flex-col items-center gap-0.5 border-t border-ink-2 pt-3">
        <p
          className="line-clamp-2 w-full text-center text-[10px] leading-tight text-nav-muted"
          title={t("branch", { name: me.location.name })}
          data-testid="current-branch"
        >
          {me.location.name}
        </p>
        <p
          className="mt-1 w-full truncate text-center text-[11px] leading-tight font-semibold text-white"
          title={me.user.displayName}
          data-testid="current-user"
        >
          {me.user.displayName}
        </p>
        <p className="text-[10px] leading-tight text-nav-muted" data-testid="current-role">
          {tRole(me.role)}
        </p>
        <button
          type="button"
          onClick={() => void logout()}
          className="mt-1.5 flex h-12 w-[72px] flex-col items-center justify-center gap-0.5 rounded-[12px] text-[11px] leading-tight font-medium text-nav-muted hover:text-white"
        >
          <span className="nav-icon" style={{ maskImage: "url(/icons/logout.svg)" }} aria-hidden />
          {t("logout")}
        </button>
      </div>
    </nav>
  );
}
