/**
 * Staff console navigation: ONE definition shared by the sidebar, the Manage tabs and the /admin entry redirect.
 *
 * The sidebar holds the screens used during service plus a single "Manage" entry; the setup screens live behind it as
 * tabs. Every entry is shown only when the role has the permission (and the plan has the feature). That is a
 * convenience: the API checks the same permission on every request.
 */

export interface NavEntry {
  href: string;
  /** Key under the `nav` messages. */
  label: string;
  permission: string;
  feature?: string;
}

export interface SidebarEntry extends NavEntry {
  /** File name in /public/icons (without .svg). */
  icon: string;
  /** Extra path prefixes that mark this entry active (e.g. the POS screens belong to Tables). */
  alsoActive?: readonly string[];
}

/** Screens used during service, in sidebar order. */
export const SERVICE_ENTRIES: readonly SidebarEntry[] = [
  {
    href: "/tables",
    icon: "tables",
    label: "tables",
    permission: "tables.view",
    alsoActive: ["/pos", "/checkout"],
  },
  { href: "/kitchen", icon: "kitchen", label: "kitchen", permission: "kitchen.view" },
  { href: "/floor", icon: "order", label: "floor", permission: "floor.view" },
  {
    href: "/online",
    icon: "online",
    label: "online",
    permission: "online_orders.view",
    feature: "online_ordering",
  },
  { href: "/sales", icon: "sales", label: "sales", permission: "sales.view" },
];

/** Setup screens grouped under "Manage", in tab order. Their routes are unchanged (deep links keep working). */
export const MANAGE_TABS: readonly NavEntry[] = [
  { href: "/admin/menu", label: "menu", permission: "menu.manage" },
  { href: "/admin/menus", label: "menus", permission: "menu.manage" },
  { href: "/admin/storefront", label: "storefront", permission: "storefront.manage" },
  { href: "/admin/tables", label: "tableQr", permission: "tables.manage" },
  { href: "/admin/staff", label: "staff", permission: "staff.manage" },
  { href: "/admin/settings", label: "settings", permission: "settings.view" },
];

export const MANAGE_PREFIX = "/admin";

export interface Access {
  can: (permission: string) => boolean;
  hasFeature: (feature: string) => boolean;
}

export function allowed(entry: NavEntry, access: Access): boolean {
  return access.can(entry.permission) && (!entry.feature || access.hasFeature(entry.feature));
}

/** The Manage tabs this person may open (empty = no Manage entry at all). */
export function manageTabsFor(access: Access): NavEntry[] {
  return MANAGE_TABS.filter((t) => allowed(t, access));
}

/** True when `pathname` is `href` itself or a page below it. */
export function isWithin(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** The Manage tab a path belongs to (null = not a Manage page, or the bare /admin entry). */
export function manageTabFor(pathname: string): NavEntry | null {
  return MANAGE_TABS.find((t) => isWithin(pathname, t.href)) ?? null;
}
