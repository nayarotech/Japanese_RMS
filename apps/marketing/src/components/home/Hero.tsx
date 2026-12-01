import Link from "next/link";
import type { Dictionary } from "@/content";
import { screens } from "@/content/screens";
import { localePath, type Locale } from "@/lib/site";
import { Display, Phone, Tablet } from "../Device";
import { vars } from "@/lib/style";
import { ArrowRight, Check } from "../Icons";

/**
 * Hero: the claim on the left, the working system on the right — three real screens (POS tablet, kitchen display,
 * guest phone) with the path of one order from the guest's phone to the kitchen.
 */
export function Hero({ locale, t }: { locale: Locale; t: Dictionary }) {
  const h = t.hero;
  return (
    <section aria-labelledby="hero-title" className="relative overflow-hidden">
      {/* Studio ground for the devices: the product's canvas grey, bleeding off the right edge. */}
      <div
        aria-hidden="true"
        className="absolute inset-y-0 right-0 hidden w-[46%] rounded-bl-[48px] bg-canvas lg:block"
      />
      <div className="wrap relative grid items-center gap-12 pb-16 pt-10 sm:pt-14 lg:min-h-[calc(100svh-72px)] lg:grid-cols-12 lg:gap-8 lg:pb-20 lg:pt-6">
        <div className="lg:col-span-6">
          <p className="t-kicker enter" style={vars({ "--i": 0 })}>
            {h.kicker}
          </p>
          <h1
            id="hero-title"
            className="t-display enter mt-5 !text-[clamp(2.125rem,1.1rem+2.9vw,3.375rem)]"
            style={vars({ "--i": 1 })}
          >
            {h.titleLines.map((line) => (
              <span key={line} className="block">
                {line}
              </span>
            ))}
          </h1>
          <p className="t-lead enter mt-6 max-w-[34rem]" style={vars({ "--i": 2 })}>
            {h.lead}
          </p>
          <div className="enter mt-9 flex flex-col gap-3 sm:flex-row" style={vars({ "--i": 3 })}>
            <Link
              href={`${localePath(locale, "/contact")}?topic=demo`}
              className="btn btn-primary btn-lg"
            >
              {t.common.demo}
              <ArrowRight className="btn-arrow size-4" />
            </Link>
            <Link href={localePath(locale, "/features")} className="btn btn-secondary btn-lg">
              {t.common.seeFeatures}
            </Link>
          </div>
          <ul
            className="enter mt-9 flex flex-wrap gap-x-6 gap-y-2.5 text-[13.5px] font-medium text-ink-2"
            style={vars({ "--i": 4 })}
          >
            {h.facts.map((f) => (
              <li key={f} className="flex items-center gap-2">
                <span className="grid size-5 place-items-center rounded-full bg-brand-tint text-brand">
                  <Check className="size-3" />
                </span>
                {f}
              </li>
            ))}
          </ul>
        </div>

        <div className="lg:col-span-6">
          <HeroStage locale={locale} liveLabel={h.liveLabel} />
        </div>
      </div>
    </section>
  );
}

function HeroStage({ locale, liveLabel }: { locale: Locale; liveLabel: string }) {
  return (
    <div className="relative mx-auto w-full max-w-[760px] lg:w-[122%] lg:max-w-none">
      {/* Stage keeps a fixed aspect ratio so the composition scales as one piece. */}
      <div className="relative aspect-[6/5] sm:aspect-[7/5] lg:aspect-[6/5]">
        <Display
          screen={screens.kitchen}
          locale={locale}
          sizes="(min-width: 1024px) 440px, 60vw"
          className="enter-device absolute right-0 top-[3%] w-[60%]"
          style={vars({ "--i": 0 })}
        />
        <Tablet
          screen={screens.pos}
          locale={locale}
          sizes="(min-width: 1024px) 560px, 78vw"
          priority
          className="enter-device absolute left-[5%] top-[31%] w-[74%] sm:top-[27%] lg:top-[31%]"
          style={vars({ "--i": 1 })}
        />
        <Phone
          screen={screens.qrMenu}
          locale={locale}
          sizes="(min-width: 1024px) 170px, 24vw"
          priority
          className="enter-device absolute bottom-0 left-[-2%] w-[23%] sm:w-[20%] lg:w-[23%]"
          style={vars({ "--i": 2 })}
        />

        {/* The order's path: guest phone -> kitchen display. */}
        <svg
          aria-hidden="true"
          viewBox="0 0 100 83.33"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 hidden h-full w-full sm:block"
        >
          <path
            id="hero-route"
            d="M 12 46 C 12 24, 24 12, 41 12"
            fill="none"
            stroke="var(--color-brand)"
            strokeWidth="1.5"
            strokeDasharray="3 4"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
          <circle r="0.9" fill="var(--color-brand)" className="travel-dot">
            <animateMotion dur="3.2s" repeatCount="indefinite" rotate="auto">
              <mpath href="#hero-route" />
            </animateMotion>
          </circle>
        </svg>
        <p
          className="enter absolute left-[6%] top-[6%] hidden items-center gap-2 rounded-full bg-white px-3.5 py-2 text-[12.5px] font-bold text-ink shadow-[0_0_0_1px_var(--color-line),0_10px_24px_-12px_rgb(16_20_23/0.35)] sm:inline-flex"
          style={vars({ "--i": 6 })}
        >
          <span className="live-dot relative size-2 rounded-full bg-brand" />
          {liveLabel}
        </p>
      </div>
    </div>
  );
}
