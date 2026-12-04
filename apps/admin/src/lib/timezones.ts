import { useTranslations } from "next-intl";

/**
 * Time zones a branch can be created in. The branch's clock decides opening hours, menu times (breakfast / lunch /
 * dinner) and time-based prices, so it must match where the restaurant actually is. Labels: `timeZones.<value>`.
 */
export const TIME_ZONES = ["Asia/Tokyo", "Asia/Kathmandu", "America/New_York"] as const;
export type BranchTimeZone = (typeof TIME_ZONES)[number];
export const DEFAULT_TIME_ZONE: BranchTimeZone = "Asia/Tokyo";

/** Readable label ("Nepal (Asia/Kathmandu)"); zones outside the list (older branches) show their IANA name. */
export function useTimeZoneLabel(): (tz: string) => string {
  const t = useTranslations("timeZones");
  return (tz) => (t.has(tz) ? `${t(tz)} (${tz})` : tz);
}
