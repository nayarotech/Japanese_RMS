import type { Locale } from "@/lib/site";
import { en } from "./en";
import { ja, type Dictionary } from "./ja";

export type { Dictionary };

export function getDictionary(locale: Locale): Dictionary {
  return locale === "en" ? en : ja;
}
