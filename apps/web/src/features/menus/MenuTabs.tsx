"use client";
/**
 * Compact menu switcher (Lunch / Dinner / All-Day / custom) shared by the POS, the table QR menu and the online
 * storefront. Available menus are selectable tabs; menus that are not available at this time are shown as muted,
 * non-interactive labels with their next start time, so nobody mistakes them for orderable.
 */
import type { MenuAvailabilityDto } from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import { ALL_MENUS, menuName, whenLabel } from "./availability";

export function MenuTabs({
  availability,
  selected,
  onSelect,
  variant = "customer",
  className = "",
}: {
  availability: MenuAvailabilityDto | null | undefined;
  selected: string;
  onSelect: (menuId: string) => void;
  variant?: "customer" | "staff";
  className?: string;
}) {
  const t = useTranslations("menuTabs");
  const locale = useLocale();
  if (!availability || availability.menus.length < 2) return null;
  const selectable = availability.browseOnly
    ? availability.menus
    : availability.menus.filter((m) => m.isAvailable);
  const later = availability.browseOnly ? [] : availability.menus.filter((m) => !m.isAvailable);
  // A single available menu needs no tabs; the upcoming ones are still worth a hint.
  const tabs: { id: string; label: string; sub: string | null }[] =
    selectable.length > 1 ? [{ id: ALL_MENUS, label: t("all"), sub: null }] : [];
  for (const m of selectable.length > 1 ? selectable : []) {
    tabs.push({
      id: m.id,
      label: menuName(m.name, locale),
      sub:
        m.availableUntil && !availability.browseOnly
          ? t("until", {
              time: whenLabel(
                m.availableUntil,
                availability.serviceTime,
                availability.timeZone,
                locale,
              ),
            })
          : null,
    });
  }
  if (tabs.length === 0 && later.length === 0) return null;

  const base =
    variant === "staff"
      ? "h-11 shrink-0 rounded-full border px-[18px] text-[14px] font-semibold whitespace-nowrap"
      : "h-10 shrink-0 rounded-full px-4 text-[14px] font-semibold whitespace-nowrap transition-[background-color,color,transform] active:scale-95";
  const on = variant === "staff" ? "border-brand bg-brand text-white" : "bg-brand text-white";
  const off =
    variant === "staff"
      ? "border-line bg-white text-ink-2"
      : "bg-chip text-ink-2 hover:bg-line-soft";

  return (
    <div
      role="group"
      aria-label={t("label")}
      className={`flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${className}`}
    >
      {tabs.map((tab) => {
        const active = selected === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            aria-pressed={active}
            onClick={() => onSelect(tab.id)}
            className={`${base} ${active ? on : off}`}
          >
            {tab.label}
            {tab.sub && (
              <span
                className={`ml-1.5 text-[12px] font-medium ${active ? "text-white/80" : "text-muted"}`}
              >
                {tab.sub}
              </span>
            )}
          </button>
        );
      })}
      {later.map((m) => (
        <span
          key={m.id}
          aria-disabled="true"
          title={t("notNow")}
          className={`${base} ${variant === "staff" ? "border-dashed border-line bg-transparent" : "bg-transparent ring-1 ring-line ring-inset"} inline-flex cursor-default items-center text-muted`}
        >
          {menuName(m.name, locale)}
          <span className="ml-1.5 text-[12px] font-medium">
            {m.nextAvailableAt
              ? t("from", {
                  time: whenLabel(
                    m.nextAvailableAt,
                    availability.serviceTime,
                    availability.timeZone,
                    locale,
                  ),
                })
              : t("notNow")}
          </span>
        </span>
      ))}
    </div>
  );
}
