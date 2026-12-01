import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import type { Dictionary } from "@/content";
import { screens, type Screen } from "@/content/screens";
import { localePath, type Locale } from "@/lib/site";
import { Display, Phone, Tablet, Tile, Window } from "../Device";
import { ArrowRight, Check } from "../Icons";
import { SectionHeading } from "../Section";

type Feature = Dictionary["features"]["pos"];

export function FeatureTag({ children, plan }: { children: ReactNode; plan?: string | undefined }) {
  return (
    <p className="flex flex-wrap items-center gap-2">
      <span className="tag-brand text-[13px] font-bold tracking-[0.06em]">{children}</span>
      {plan ? (
        <span className="rounded-full border border-line px-2.5 text-[11.5px] font-medium leading-6 text-muted">
          {plan}
        </span>
      ) : null}
    </p>
  );
}

export function Points({ items, tone = "light" }: { items: string[]; tone?: "light" | "night" }) {
  return (
    <ul className="mt-7 grid gap-3">
      {items.map((x) => (
        <li
          key={x}
          className={`flex gap-3 text-[15px] leading-[1.8] ${tone === "night" ? "text-night-text" : "text-ink-2"}`}
        >
          <span
            className={`mt-[3px] grid size-5 shrink-0 place-items-center rounded-full ${
              tone === "night" ? "bg-white/10 text-white" : "bg-brand-tint text-brand"
            }`}
          >
            <Check className="size-3" />
          </span>
          {x}
        </li>
      ))}
    </ul>
  );
}

/** Heading block for one feature. `as` lets the features page use h2 while the home page nests h3. */
export function FeatureText({
  f,
  plan,
  points = true,
  as: H = "h3",
  tone = "light",
  id,
}: {
  f: Feature;
  plan?: string | undefined;
  points?: boolean | undefined;
  as?: "h2" | "h3" | undefined;
  tone?: "light" | "night";
  id?: string;
}) {
  return (
    <div>
      <FeatureTag plan={plan}>{f.tag}</FeatureTag>
      <H id={id} className="t-h2 mt-4 !text-[clamp(1.5rem,1.15rem+1.3vw,2.25rem)]">
        {f.title}
      </H>
      <p
        className={`mt-5 max-w-[34rem] text-[16px] leading-[2] ${tone === "night" ? "text-night-text" : "text-ink-2"}`}
      >
        {f.body}
      </p>
      {points ? <Points items={f.points} tone={tone} /> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ blocks */

export function PosBlock({ locale, t, as, points = true }: BlockProps) {
  return (
    <div className="grid items-center gap-12 lg:grid-cols-12 lg:gap-10">
      <div className="lg:col-span-5">
        <FeatureText f={t.features.pos} as={as} points={points} id="pos" />
      </div>
      <div className="relative lg:col-span-7">
        <Tablet
          screen={screens.pos}
          locale={locale}
          sizes="(min-width: 1024px) 680px, 92vw"
          className="lg:ml-6"
        />
        <Tile
          screen={screens.journeyCheckout}
          locale={locale}
          sizes="200px"
          className="absolute -bottom-14 -left-2 hidden w-[25%] max-w-[190px] sm:block lg:-left-12"
        />
      </div>
    </div>
  );
}

export function QrBlock({ locale, t, as, points = true }: BlockProps) {
  return (
    <div className="grid items-center gap-14 lg:grid-cols-12 lg:gap-10">
      <div className="order-2 flex items-start justify-center gap-5 sm:gap-8 lg:order-1 lg:col-span-6 lg:justify-start">
        <Phone
          screen={screens.qrMenu}
          locale={locale}
          sizes="(min-width: 1024px) 250px, 42vw"
          className="w-[46%] max-w-[260px]"
        />
        <Phone
          screen={screens.qrStatus}
          locale={locale}
          sizes="(min-width: 1024px) 250px, 42vw"
          className="mt-16 w-[46%] max-w-[260px]"
        />
      </div>
      <div className="order-1 lg:order-2 lg:col-span-6 lg:pl-8">
        <FeatureText f={t.features.qr} as={as} points={points} id="qr" />
      </div>
    </div>
  );
}

export function KitchenBlock({ locale, t, as, points = true }: BlockProps) {
  return (
    <div>
      <div className="grid gap-10 lg:grid-cols-12 lg:items-end">
        <div className="lg:col-span-6">
          <FeatureText f={t.features.kitchen} as={as} points={false} tone="night" id="kitchen" />
        </div>
        {points ? (
          <div className="lg:col-span-5 lg:col-start-8">
            <Points items={t.features.kitchen.points} tone="night" />
          </div>
        ) : null}
      </div>
      <Display
        screen={screens.kitchen}
        locale={locale}
        sizes="(min-width: 1240px) 1100px, 94vw"
        className="mx-auto mt-14 max-w-[1100px] shadow-[0_0_0_1px_rgb(255_255_255/0.08),0_60px_120px_-40px_rgb(0_0_0/0.9)]"
      />
    </div>
  );
}

export function FloorBlock({ locale, t, as, points = true }: BlockProps) {
  return (
    <div className="grid items-center gap-12 lg:grid-cols-12 lg:gap-10">
      <div className="lg:col-span-6 lg:col-start-1">
        <FeatureText f={t.features.floor} as={as} points={points} id="floor" />
      </div>
      <div className="flex justify-center lg:col-span-5 lg:col-start-8">
        <Phone
          screen={screens.floor}
          locale={locale}
          sizes="(min-width: 1024px) 300px, 60vw"
          className="w-[64%] max-w-[300px]"
        />
      </div>
    </div>
  );
}

export function MenuBlock({ locale, t, as, points = true }: BlockProps) {
  return (
    <div className="grid items-center gap-12 lg:grid-cols-12 lg:gap-10">
      <div className="order-2 lg:order-1 lg:col-span-7">
        <Window
          screen={screens.menuAdmin}
          locale={locale}
          sizes="(min-width: 1024px) 700px, 94vw"
        />
      </div>
      <div className="order-1 lg:order-2 lg:col-span-5 lg:pl-6">
        <FeatureText f={t.features.menu} as={as} points={points} id="menu" />
      </div>
    </div>
  );
}

export function ScheduleBlock({ locale, t, as, points = true }: BlockProps) {
  return (
    <div className="grid items-center gap-12 lg:grid-cols-12 lg:gap-10">
      <div className="lg:col-span-5">
        <FeatureText f={t.features.schedule} as={as} points={points} id="schedule" />
      </div>
      <div className="lg:col-span-7">
        <Window screen={screens.schedule} locale={locale} sizes="(min-width: 1024px) 700px, 94vw" />
      </div>
    </div>
  );
}

export function OnlineBlock({ locale, t, as, points = true }: BlockProps) {
  return (
    <div className="grid items-center gap-12 lg:grid-cols-12 lg:gap-10">
      <div className="lg:col-span-5">
        <FeatureText
          f={t.features.online}
          plan={t.common.planStandard}
          as={as}
          points={points}
          id="online"
        />
      </div>
      <div className="relative pb-10 lg:col-span-7 lg:pb-0">
        <Window
          screen={screens.online}
          locale={locale}
          sizes="(min-width: 1024px) 660px, 94vw"
          className="sm:ml-[18%]"
        />
        <Phone
          screen={screens.store}
          locale={locale}
          sizes="(min-width: 1024px) 190px, 30vw"
          className="absolute -bottom-2 left-0 w-[27%] max-w-[200px] lg:-bottom-12"
        />
      </div>
    </div>
  );
}

export function AdminBlock({ locale, t, as, points = true }: BlockProps) {
  return (
    <div className="grid items-center gap-12 lg:grid-cols-12 lg:gap-10">
      <div className="order-2 lg:order-1 lg:col-span-7">
        <Window screen={screens.tables} locale={locale} sizes="(min-width: 1024px) 700px, 94vw" />
      </div>
      <div className="order-1 lg:order-2 lg:col-span-5 lg:pl-6">
        <FeatureText f={t.features.admin} as={as} points={points} id="admin" />
      </div>
    </div>
  );
}

type BlockProps = { locale: Locale; t: Dictionary; as?: "h2" | "h3" | undefined; points?: boolean };

/* ------------------------------------------------------------ home section */

/** Home page: three large showcases, then the remaining five features in an asymmetric grid of real screens. */
export function HomeFeatures({
  locale,
  t,
  index = "03",
}: {
  locale: Locale;
  t: Dictionary;
  index?: string;
}) {
  const f = t.features;
  return (
    <>
      <section aria-labelledby="features-title" className="section bg-white">
        <div className="wrap">
          <SectionHeading
            index={index}
            kicker={f.kicker}
            title={f.title}
            lead={f.lead}
            id="features-title"
          />
          <div className="mt-20 lg:mt-24">
            <PosBlock locale={locale} t={t} />
          </div>
        </div>
      </section>

      <section aria-label={f.qr.tag} className="section bg-canvas">
        <div className="wrap">
          <QrBlock locale={locale} t={t} />
        </div>
      </section>

      <section aria-label={f.kitchen.tag} className="on-night section bg-night text-white">
        <div className="wrap">
          <KitchenBlock locale={locale} t={t} />
        </div>
      </section>

      <section aria-label={t.featuresPage.index} className="section bg-white">
        <div className="wrap">
          <div className="grid gap-5 lg:grid-cols-12">
            <Card className="lg:col-span-7" href={`${localePath(locale, "/features")}#online`}>
              <CardText
                tag={f.online.tag}
                plan={t.common.planStandard}
                title={f.online.title}
                body={f.online.body}
              />
              <div className="relative -mb-9 mt-8 h-[300px] overflow-hidden sm:h-[360px]">
                <div className="absolute left-[18%] top-0 hidden w-full sm:block sm:w-[92%]">
                  <Window
                    screen={screens.onlineMain}
                    locale={locale}
                    sizes="(min-width: 1024px) 600px, 90vw"
                    decorative
                  />
                </div>
                <Phone
                  screen={screens.store}
                  locale={locale}
                  sizes="160px"
                  decorative
                  className="absolute left-1/2 top-0 w-[58%] max-w-[250px] -translate-x-1/2 sm:left-0 sm:top-8 sm:w-[27%] sm:max-w-[180px] sm:translate-x-0"
                />
              </div>
            </Card>
            <Card className="lg:col-span-5" href={`${localePath(locale, "/features")}#floor`}>
              <CardText tag={f.floor.tag} title={f.floor.title} body={f.floor.body} />
              <div className="relative -mb-9 mt-8 h-[300px] overflow-hidden sm:h-[360px]">
                <Phone
                  screen={screens.floor}
                  locale={locale}
                  sizes="240px"
                  decorative
                  className="absolute left-1/2 top-0 w-[58%] max-w-[250px] -translate-x-1/2"
                />
              </div>
            </Card>
            <Card className="lg:col-span-5" href={`${localePath(locale, "/features")}#menu`}>
              <CardText tag={f.menu.tag} title={f.menu.title} body={f.menu.body} />
              <CropPeek screen={screens.menuAdmin} zoom={210} x={7.5} y={6} sizes="900px" />
            </Card>
            <Card className="lg:col-span-4" href={`${localePath(locale, "/features")}#schedule`}>
              <CardText tag={f.schedule.tag} title={f.schedule.title} body={f.schedule.body} />
              <CropPeek screen={screens.schedule} zoom={250} x={13} y={7} sizes="840px" />
            </Card>
            <Card className="lg:col-span-3" href={`${localePath(locale, "/features")}#admin`}>
              <CardText tag={f.admin.tag} title={f.admin.title} />
              <ul className="mt-6 grid gap-2.5">
                {f.admin.points.map((x) => (
                  <li key={x} className="flex gap-2.5 text-[14px] leading-[1.7] text-ink-2">
                    <Check className="mt-1 size-3.5 shrink-0 text-brand" />
                    {x}
                  </li>
                ))}
              </ul>
            </Card>
          </div>
          <div className="mt-14 flex justify-center">
            <Link href={localePath(locale, "/features")} className="btn btn-secondary btn-lg">
              {t.common.seeAllFeatures}
              <ArrowRight className="btn-arrow size-4" />
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}

function Card({
  children,
  className = "",
  href,
}: {
  children: ReactNode;
  className?: string;
  href: string;
}) {
  return (
    <Link
      href={href}
      className={`lift group relative flex flex-col overflow-hidden rounded-[20px] bg-canvas p-7 sm:p-9 ${className}`}
    >
      {children}
    </Link>
  );
}

function CardText({
  tag,
  plan,
  title,
  body,
}: {
  tag: string;
  plan?: string;
  title: string;
  body?: string;
}) {
  return (
    <div>
      <FeatureTag plan={plan}>{tag}</FeatureTag>
      <h3 className="t-h3 mt-3 max-w-[26rem]">{title}</h3>
      {body ? (
        <p className="mt-3 max-w-[30rem] text-[14.5px] leading-[1.9] text-ink-2">{body}</p>
      ) : null}
    </div>
  );
}

/**
 * A readable close-up of a large admin screen, bleeding off the card's bottom edge.
 * zoom = image width as % of the card; x / y = how far to shift the image, as % of its own size.
 */
function CropPeek({
  screen,
  zoom,
  x,
  y,
  sizes,
}: {
  screen: Screen;
  zoom: number;
  x: number;
  y: number;
  sizes: string;
}) {
  return (
    <div className="relative -mx-7 -mb-9 mt-8 h-[230px] overflow-hidden border-t border-line bg-white sm:-mx-9">
      <Image
        src={screen.src}
        width={screen.width}
        height={screen.height}
        alt=""
        sizes={sizes}
        quality={90}
        className="absolute left-0 top-0 max-w-none origin-top-left transition-transform duration-500 group-hover:scale-[1.02]"
        style={{
          width: `${String(zoom)}%`,
          transform: `translate(-${String(x)}%, -${String(y)}%)`,
        }}
      />
    </div>
  );
}
