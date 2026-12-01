import Image from "next/image";
import Link from "next/link";
import type { Dictionary } from "@/content";
import { screens } from "@/content/screens";
import { localePath, type Locale } from "@/lib/site";
import { ArrowRight } from "./Icons";

/**
 * Closing call to action: the product's dark ink with the guest's order-status screen rising from the bottom edge —
 * the story ends where it started, on the guest's phone.
 */
export function FinalCta({ locale, t }: { locale: Locale; t: Dictionary }) {
  return (
    <section
      aria-labelledby="cta-title"
      className="on-night relative overflow-hidden bg-night text-white"
    >
      <div className="wrap grid items-center gap-12 pt-24 lg:grid-cols-12 lg:pt-28">
        <div className="pb-4 lg:col-span-7 lg:pb-28">
          <h2
            id="cta-title"
            className="t-h2 max-w-[18em] !text-[clamp(1.875rem,1.3rem+2.4vw,3.25rem)]"
          >
            {t.finalCta.title}
          </h2>
          <p className="t-lead mt-6 max-w-[34rem]">{t.finalCta.lead}</p>
          <div className="mt-10 flex flex-col gap-3 sm:flex-row">
            <Link
              href={`${localePath(locale, "/contact")}?topic=demo`}
              className="btn btn-primary btn-lg"
            >
              {t.common.demo}
              <ArrowRight className="btn-arrow size-4" />
            </Link>
            <Link href={localePath(locale, "/pricing")} className="btn btn-secondary btn-lg">
              {t.common.seePricing}
            </Link>
          </div>
        </div>
        <div className="relative flex h-[300px] justify-center sm:h-[360px] lg:col-span-5 lg:h-[480px] lg:self-end">
          <div className="device device-phone absolute top-0 w-[62%] max-w-[300px] rounded-b-none pb-0">
            <div className="device-screen rounded-b-none">
              <Image
                src={screens.qrStatus.src}
                width={screens.qrStatus.width}
                height={screens.qrStatus.height}
                alt={screens.qrStatus.alt[locale]}
                sizes="300px"
                quality={90}
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
