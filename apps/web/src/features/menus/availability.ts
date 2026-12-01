"use client";
/**
 * Client helpers for server-resolved menu availability (POS, table QR menu, online storefront).
 *
 * The server decides which menus are orderable; the browser only (1) refreshes exactly when the server said the
 * menus change (`nextChangeAt`, measured against the SERVER's `serviceTime`, so a wrong phone clock does not matter),
 * (2) re-checks when a sleeping phone wakes up, and (3) filters what is shown by the selected menu tab. Choosing a
 * tab never unlocks anything: unavailable menus carry no items, and every order is re-validated by the server.
 */
import type { LocalizedName, MenuAvailabilityDto } from "@restaurant-platform/contracts";
import { useEffect, useRef } from "react";

const MAX_DELAY_MS = 6 * 3600_000; // re-check at least every 6 hours on long-lived screens

export function useAvailabilityRefresh(
  availability: Pick<MenuAvailabilityDto, "nextChangeAt" | "serviceTime"> | null | undefined,
  refetch: () => void,
): void {
  const handler = useRef(refetch);
  handler.current = refetch;
  const next = availability?.nextChangeAt ?? null;
  const serverNow = availability?.serviceTime ?? null;

  useEffect(() => {
    if (!next || !serverNow) return;
    const receivedAt = Date.now();
    const due = Date.parse(next) - Date.parse(serverNow);
    // A small random delay spreads the refetches of many devices; +500 ms lands safely after the boundary.
    const delay = Math.min(MAX_DELAY_MS, Math.max(1000, due + 500 + Math.random() * 1500));
    const timer = setTimeout(() => {
      handler.current();
    }, delay);
    // Phones suspend timers while asleep: when the page is visible again and the boundary has passed, refetch.
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - receivedAt >= due)
        handler.current();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [next, serverNow]);
}

export const ALL_MENUS = "all";

/** Keeps only the items of one menu (in that menu's order inside each category); "all" returns everything. */
export function filterByMenu<C extends { items: readonly { id: string }[] }>(
  categories: readonly C[],
  availability: MenuAvailabilityDto | null | undefined,
  menuId: string,
): C[] {
  if (menuId === ALL_MENUS || !availability) return [...categories];
  const menu = availability.menus.find((m) => m.id === menuId);
  if (!menu) return [...categories];
  const order = new Map(menu.itemIds.map((id, i) => [id, i]));
  return categories
    .map((c) => ({
      ...c,
      items: c.items
        .filter((i) => order.has(i.id))
        .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)),
    }))
    .filter((c) => c.items.length > 0);
}

/** The selected tab, falling back to "all" when that menu is no longer available. */
export function validMenuTab(
  availability: MenuAvailabilityDto | null | undefined,
  selected: string,
): string {
  if (selected === ALL_MENUS || !availability) return ALL_MENUS;
  const m = availability.menus.find((x) => x.id === selected);
  return m && (m.isAvailable || availability.browseOnly) ? selected : ALL_MENUS;
}

export function menuName(name: LocalizedName, locale: string): string {
  return locale === "en" && name.en ? name.en : name.ja;
}

/** "17:00" today, otherwise "Mon 11:00" / "月 11:00", in the branch's time zone. */
export function whenLabel(
  iso: string,
  reference: string,
  timeZone: string,
  locale: string,
): string {
  const loc = locale === "ja" ? "ja-JP" : "en-GB";
  const day = (d: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(d));
  const time = new Intl.DateTimeFormat(loc, {
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(new Date(iso));
  if (day(iso) === day(reference)) return time;
  const weekday = new Intl.DateTimeFormat(loc, { weekday: "short", timeZone }).format(
    new Date(iso),
  );
  return `${weekday} ${time}`;
}
