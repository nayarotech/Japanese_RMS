"use client";
/**
 * Menu browsing shared by the table-QR menu and the online storefront: a menu heading, local search, category
 * navigation that follows the scroll position (sticky horizontal tabs, or a left column on table tablets with
 * `layout="sidebar"`), and every category as a section on one page.
 *
 * The page sets `--header-h` (its sticky header height) so the tabs and section anchors sit just below it.
 */
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { MenuItemImage } from "../../components/MenuItemImage";
import { formatYen, pickName } from "../../lib/format";
import { pickDescription } from "./ItemSheet";
import { needsChoice } from "./options";
import { searchMenu } from "./search";
import { AllergenIcons, TagBadges } from "./tags";
import type { CustomerCategory, CustomerMenuItem } from "./types";
import { EmptyState, Icon } from "./ui";

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function MenuBrowser({
  menu,
  canOrder,
  quantityOf,
  onOpen,
  onQuickAdd,
  before,
  layout = "tabs",
}: {
  menu: readonly CustomerCategory[];
  canOrder: boolean;
  quantityOf: (itemId: string) => number;
  onOpen: (item: CustomerMenuItem) => void;
  onQuickAdd: (item: CustomerMenuItem) => void;
  /** Rendered between the search and the first category (e.g. featured dishes); hidden while searching. */
  before?: ReactNode;
  /** "sidebar": a vertical category column on the left (~28% wide), the dine-in tablet layout. */
  layout?: "tabs" | "sidebar";
}) {
  const sidebar = layout === "sidebar" && menu.length > 1;
  const t = useTranslations("customer");
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<string | null>(menu[0]?.id ?? null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const lockUntil = useRef(0);
  // The category the guest tapped: stays selected while its section is on screen, even when the page cannot scroll
  // far enough to bring a short last category to the top.
  const pinned = useRef<string | null>(null);
  const results = useMemo(() => searchMenu(menu, query), [menu, query]);
  const searching = query.trim().length > 0;
  const total = menu.reduce((n, c) => n + c.items.length, 0);

  // Scroll spy: the active category is the last one whose section top has passed under the sticky bars; at the very
  // bottom of the page it is the last category (short final sections never reach the top).
  useEffect(() => {
    if (searching) return;
    const sections = menu
      .map((c) => document.getElementById(`cat-${c.id}`))
      .filter((x): x is HTMLElement => x !== null);
    const first = sections[0];
    const last = sections[sections.length - 1];
    if (!first || !last) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      if (Date.now() < lockUntil.current) return;
      const offset = parseFloat(getComputedStyle(first).scrollMarginTop) + 4 || 80;
      if (pinned.current) {
        const el = document.getElementById(`cat-${pinned.current}`);
        const box = el?.getBoundingClientRect();
        if (box && box.top < window.innerHeight && box.bottom > offset) return;
        pinned.current = null;
      }
      const atBottom =
        window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      let current = first;
      if (atBottom && window.scrollY > 0) current = last;
      else
        for (const sec of sections) {
          if (sec.getBoundingClientRect().top <= offset) current = sec;
          else break;
        }
      setActive(current.id.slice(4));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [menu, searching]);

  // Keep the active tab visible in the strip (horizontal) or the column (vertical).
  useEffect(() => {
    const strip = tabsRef.current;
    const tab = strip?.querySelector<HTMLElement>(`[data-cat="${active ?? ""}"]`);
    if (!strip || !tab) return;
    const behavior = reducedMotion() ? "auto" : "smooth";
    if (sidebar) {
      const top = tab.offsetTop - strip.clientHeight / 2 + tab.clientHeight / 2;
      strip.scrollTo({ top, behavior });
    } else {
      const left = tab.offsetLeft - strip.clientWidth / 2 + tab.clientWidth / 2;
      strip.scrollTo({ left, behavior });
    }
  }, [active, sidebar]);

  const goTo = (id: string) => {
    setActive(id);
    pinned.current = id;
    lockUntil.current = Date.now() + 900;
    document
      .getElementById(`cat-${id}`)
      ?.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
  };

  const card = (i: CustomerMenuItem) => (
    <FoodCard
      key={i.id}
      item={i}
      canOrder={canOrder}
      inCart={quantityOf(i.id)}
      compact={sidebar}
      onOpen={() => onOpen(i)}
      // A dish with a required choice (e.g. rice size) opens its sheet instead of adding blindly.
      onQuickAdd={() => (needsChoice(i) ? onOpen(i) : onQuickAdd(i))}
    />
  );

  return (
    <div>
      <div className="px-4 pt-6 sm:px-6">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-[22px] font-bold tracking-tight">{t("menuTitle")}</h2>
          {total > 0 && (
            <span className="text-[13px] text-muted">{t("menuCount", { count: total })}</span>
          )}
        </div>
        <label className="relative mt-3 block">
          <span className="sr-only">{t("searchLabel")}</span>
          <span
            aria-hidden
            className="nav-icon absolute top-1/2 left-4 size-[18px] -translate-y-1/2 text-muted"
            style={{ maskImage: "url(/icons/search.svg)" }}
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("searchPlaceholder")}
            enterKeyHint="search"
            className="h-12 w-full rounded-[14px] border border-transparent bg-chip pr-4 pl-11 text-[16px] transition-colors placeholder:text-muted focus:border-ink focus:bg-white"
          />
        </label>
      </div>

      {!searching && menu.length > 1 && !sidebar && (
        <nav
          aria-label={t("categories")}
          className="sticky top-[var(--header-h)] z-20 mt-3 border-b border-line-soft bg-white/95 backdrop-blur"
        >
          <div
            ref={tabsRef}
            className="flex gap-1.5 overflow-x-auto px-4 py-2.5 [mask-image:linear-gradient(to_right,transparent,black_12px,black_calc(100%-28px),transparent)] [scrollbar-width:none] sm:px-6 [&::-webkit-scrollbar]:hidden"
          >
            {menu.map((c) => (
              <button
                key={c.id}
                type="button"
                data-cat={c.id}
                aria-current={active === c.id ? "true" : undefined}
                onClick={() => goTo(c.id)}
                className={`h-10 shrink-0 rounded-full px-4 text-[14px] font-semibold whitespace-nowrap transition-[background-color,color,transform] active:scale-95 ${active === c.id ? "bg-ink text-white" : "text-ink-2 hover:bg-chip"}`}
              >
                {pickName(c.name, locale)}
              </button>
            ))}
          </div>
        </nav>
      )}

      {searching ? (
        <section aria-live="polite" className="rp-fade px-4 pt-5 sm:px-6">
          <h2 className="text-[13px] font-semibold text-muted">
            {t("searchResults", { count: results.length })}
          </h2>
          {results.length === 0 ? (
            <EmptyState
              icon={
                <span
                  aria-hidden
                  className="nav-icon size-6"
                  style={{ maskImage: "url(/icons/search.svg)" }}
                />
              }
              title={t("noResultsTitle")}
              hint={t("noResults")}
            />
          ) : (
            <ul className="grid grid-cols-1 md:grid-cols-2 md:gap-x-8">{results.map(card)}</ul>
          )}
        </section>
      ) : (
        <>
          {before}
          <div className={sidebar ? "mt-3 flex items-stretch border-t border-line" : undefined}>
            {sidebar && (
              // The category column: its own tinted panel with a clear divider, full height of the menu.
              <nav
                aria-label={t("categories")}
                className="w-[28%] max-w-[200px] min-w-[92px] shrink-0 self-stretch border-r-2 border-line bg-chip"
              >
                <div
                  ref={tabsRef}
                  className="sticky top-[var(--header-h)] max-h-[calc(100dvh-var(--header-h))] overflow-y-auto py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                >
                  {menu.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      data-cat={c.id}
                      aria-current={active === c.id ? "true" : undefined}
                      onClick={() => goTo(c.id)}
                      className={`relative -mr-[2px] block min-h-12 w-[calc(100%+2px)] border-y px-3 py-3 text-left text-[13px] leading-snug break-words transition-colors [word-break:auto-phrase] sm:text-[14px] ${active === c.id ? "border-line bg-white font-bold text-ink before:absolute before:inset-y-0 before:left-0 before:w-1 before:bg-brand" : "border-transparent font-semibold text-ink-2 hover:bg-white/60"}`}
                    >
                      {pickName(c.name, locale)}
                    </button>
                  ))}
                </div>
              </nav>
            )}
            <div className={sidebar ? "min-w-0 flex-1" : undefined}>
              {menu.map((c) => (
                <section
                  key={c.id}
                  id={`cat-${c.id}`}
                  aria-labelledby={`cath-${c.id}`}
                  className={
                    sidebar
                      ? "scroll-mt-[var(--header-h)] pt-3 last:min-h-[calc(100dvh-var(--header-h)-120px)]"
                      : "scroll-mt-[calc(var(--header-h)+64px)] px-4 pt-7 sm:px-6"
                  }
                >
                  {sidebar ? (
                    // Category heading: a sticky band, visually distinct from dish names.
                    <h3
                      id={`cath-${c.id}`}
                      className="sticky top-[var(--header-h)] z-10 flex items-center gap-2 border-y border-line-soft bg-panel/95 px-3 py-2.5 text-[13px] font-bold tracking-wide text-ink-2 backdrop-blur sm:px-5"
                    >
                      <span aria-hidden className="h-4 w-1 rounded-full bg-brand" />
                      {pickName(c.name, locale)}
                      <span className="ml-auto rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-muted ring-1 ring-line-soft">
                        {t("itemsCount", { count: c.items.length })}
                      </span>
                    </h3>
                  ) : (
                    <h3
                      id={`cath-${c.id}`}
                      className="flex items-center gap-2 border-b-2 border-ink pb-2 text-[20px] font-bold tracking-tight"
                    >
                      {pickName(c.name, locale)}
                      <span className="text-[13px] font-medium text-muted">{c.items.length}</span>
                    </h3>
                  )}
                  <ul
                    className={`grid grid-cols-1 ${sidebar ? "px-3 sm:px-5 xl:grid-cols-2 xl:gap-x-6" : "md:grid-cols-2 md:gap-x-8"}`}
                  >
                    {c.items.map(card)}
                  </ul>
                </section>
              ))}
            </div>
          </div>
          {menu.length === 0 && (
            <EmptyState icon={<Icon.Bag className="size-6" />} title={t("menuEmpty")} />
          )}
        </>
      )}
    </div>
  );
}

/** One dish: text on the left (name, two-line description, price), photo with the add control on the right. */
export function FoodCard({
  item,
  canOrder,
  inCart,
  onOpen,
  onQuickAdd,
  compact = false,
}: {
  item: CustomerMenuItem;
  canOrder: boolean;
  inCart: number;
  onOpen: () => void;
  onQuickAdd: () => void;
  /** Narrower card (smaller photo) for the sidebar layout. */
  compact?: boolean;
}) {
  const t = useTranslations("customer");
  const locale = useLocale();
  const name = pickName(item.name, locale);
  const description = pickDescription(item.description, locale);
  return (
    <li className="group relative border-b border-line-soft last:border-b-0 md:last:border-b md:[&:nth-last-child(2):nth-child(odd)]:border-b-0">
      <button
        type="button"
        onClick={onOpen}
        aria-label={t("openItem", { name })}
        className="flex w-full items-start gap-4 rounded-[16px] py-4 text-left transition-colors"
      >
        <span
          className={`flex min-w-0 flex-1 flex-col ${compact ? "min-h-[88px]" : "min-h-[112px]"}`}
        >
          <span
            className={`block text-[16px] leading-snug font-bold break-words [word-break:auto-phrase] ${item.isAvailable ? "" : "text-muted"}`}
          >
            {name}
          </span>
          {item.isHidden && (
            <span className="mt-1 inline-flex w-fit rounded-full bg-ink/80 px-2 py-0.5 text-[11px] font-bold text-white">
              {t("hiddenInPreview")}
            </span>
          )}
          <TagBadges tags={item.tags} className="mt-1" />
          {description && (
            <span className="mt-1 line-clamp-2 block text-[13px] leading-relaxed text-muted">
              {description}
            </span>
          )}
          <AllergenIcons allergens={item.allergens} className="mt-1.5" />
          <span className="mt-auto flex flex-wrap items-center gap-x-2 gap-y-1 pt-2">
            <span
              className={`text-[16px] font-bold tabular-nums ${item.isAvailable ? "" : "text-muted line-through decoration-1"}`}
            >
              {formatYen(item.priceYen, locale)}
            </span>
            {inCart > 0 && (
              <span className="rounded-full bg-brand-tint px-2 py-0.5 text-[12px] font-bold text-brand-dark">
                {t("inOrder", { count: inCart })}
              </span>
            )}
          </span>
        </span>
        <span className="relative shrink-0">
          <MenuItemImage
            image={item.image}
            name={name}
            placeholder="neutral"
            className={`${compact ? "size-[88px]" : "size-[112px]"} rounded-[16px] motion-safe:[&_img]:group-hover:scale-[1.04] ${item.isAvailable ? "" : "grayscale"}`}
            letterClassName={compact ? "text-[28px]" : "text-[34px]"}
          />
          {!item.isAvailable && (
            <span className="absolute inset-0 flex items-center justify-center rounded-[16px] bg-ink/45">
              <span className="rounded-full bg-white px-2.5 py-1 text-[12px] font-bold text-ink">
                {t("soldOut")}
              </span>
            </span>
          )}
        </span>
      </button>
      {canOrder && item.isAvailable && (
        <button
          type="button"
          onClick={onQuickAdd}
          aria-label={t("quickAdd", { name })}
          className={`absolute right-2 bottom-6 flex size-10 items-center justify-center rounded-full shadow-md shadow-ink/20 ring-2 ring-white transition-[transform,background-color] hover:-translate-y-0.5 active:scale-90 ${inCart > 0 ? "bg-brand text-white" : "bg-white text-brand"}`}
        >
          {inCart > 0 ? (
            <span key={inCart} className="rp-pop text-[14px] font-bold tabular-nums">
              {inCart}
            </span>
          ) : (
            <Icon.Plus className="size-5" />
          )}
        </button>
      )}
    </li>
  );
}
