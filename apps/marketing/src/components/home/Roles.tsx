"use client";

import Image from "next/image";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import type { Dictionary } from "@/content";
import { screens, type Screen } from "@/content/screens";
import type { Locale } from "@/lib/site";
import { Check } from "../Icons";
import { SectionHeading } from "../Section";

const DEVICE: Record<string, { screen: Screen; kind: "phone" | "tablet" | "display" }> = {
  guest: { screen: screens.qrStatus, kind: "phone" },
  pos: { screen: screens.pos, kind: "tablet" },
  kitchen: { screen: screens.kitchen, kind: "display" },
  floor: { screen: screens.floor, kind: "phone" },
};

/** Role switcher: user-driven tabs (no autoplay) showing each role's real screen. */
export function Roles({
  locale,
  t,
  index = "04",
}: {
  locale: Locale;
  t: Dictionary;
  index?: string;
}) {
  const r = t.roles;
  const [active, setActive] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const base = useId();

  function onKey(e: KeyboardEvent<HTMLButtonElement>) {
    const n = r.tabs.length;
    const next =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? (active + 1) % n
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? (active - 1 + n) % n
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? n - 1
              : null;
    if (next === null) return;
    e.preventDefault();
    setActive(next);
    tabs.current[next]?.focus();
  }

  return (
    <section aria-labelledby="roles-title" className="section bg-white">
      <div className="wrap">
        <SectionHeading
          index={index}
          kicker={r.kicker}
          title={r.title}
          lead={r.lead}
          id="roles-title"
        />

        <div className="mt-14 grid gap-10 lg:mt-16 lg:grid-cols-12 lg:gap-12">
          <div
            role="tablist"
            aria-label={r.tabsLabel}
            aria-orientation="vertical"
            className="-mx-5 flex gap-2 overflow-x-auto px-5 pb-1 sm:mx-0 sm:px-0 lg:col-span-4 lg:flex-col lg:gap-0 lg:overflow-visible"
          >
            {r.tabs.map((tab, i) => {
              const selected = i === active;
              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabs.current[i] = el;
                  }}
                  role="tab"
                  type="button"
                  id={`${base}-tab-${tab.id}`}
                  aria-selected={selected}
                  aria-controls={`${base}-panel-${tab.id}`}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setActive(i)}
                  onKeyDown={onKey}
                  className={`group relative shrink-0 rounded-full border px-5 py-2.5 text-left text-[14.5px] font-bold transition-colors lg:rounded-none lg:border-0 lg:border-l-2 lg:px-6 lg:py-6 ${
                    selected
                      ? "border-ink bg-ink text-white lg:border-brand lg:bg-transparent lg:text-ink"
                      : "border-line text-ink-2 hover:text-ink lg:border-line"
                  }`}
                >
                  <span className="t-num mr-3 hidden text-[13px] text-muted lg:inline">
                    0{i + 1}
                  </span>
                  {tab.label}
                  <span
                    className={`mt-1.5 hidden text-[15px] font-medium lg:block ${selected ? "text-ink-2" : "text-muted"}`}
                  >
                    {tab.title}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="lg:col-span-8">
            {r.tabs.map((tab, i) => {
              const d = DEVICE[tab.id];
              if (!d) return null;
              return (
                <div
                  key={tab.id}
                  role="tabpanel"
                  id={`${base}-panel-${tab.id}`}
                  aria-labelledby={`${base}-tab-${tab.id}`}
                  hidden={i !== active}
                  className="grid items-center gap-10 rounded-[20px] bg-canvas p-6 sm:p-10 md:grid-cols-[1fr_1.1fr] lg:min-h-[560px]"
                >
                  <div className="order-2 md:order-1">
                    <h3 className="t-h3">{tab.title}</h3>
                    <ul className="mt-6 grid gap-3.5">
                      {tab.points.map((p) => (
                        <li key={p} className="flex gap-3 text-[15px] leading-[1.8] text-ink-2">
                          <span className="mt-[3px] grid size-5 shrink-0 place-items-center rounded-full bg-white text-brand shadow-[0_0_0_1px_var(--color-line)]">
                            <Check className="size-3" />
                          </span>
                          {p}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="order-1 flex justify-center md:order-2">
                    <RoleDevice screen={d.screen} kind={d.kind} locale={locale} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}

function RoleDevice({
  screen,
  kind,
  locale,
}: {
  screen: Screen;
  kind: "phone" | "tablet" | "display";
  locale: Locale;
}) {
  const cls =
    kind === "phone"
      ? "device device-phone w-[58%] max-w-[260px]"
      : kind === "tablet"
        ? "device device-tablet w-full"
        : "device device-display w-full";
  return (
    <div className={`${cls} rp-fade`}>
      <div className="device-screen">
        <Image
          src={screen.src}
          width={screen.width}
          height={screen.height}
          alt={screen.alt[locale]}
          sizes={kind === "phone" ? "260px" : "(min-width: 1024px) 460px, 80vw"}
          quality={90}
        />
      </div>
    </div>
  );
}
