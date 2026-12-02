"use client";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { LOCALE_COOKIE } from "../i18n/locale";

export function LangToggle({ className = "" }: { className?: string }) {
  const locale = useLocale();
  const t = useTranslations("common");
  const router = useRouter();
  const next = locale === "ja" ? "en" : "ja";
  return (
    <button
      type="button"
      className={`rounded px-2 py-1 text-[12px] font-medium hover:underline ${className}`}
      aria-label={t("switchLanguage")}
      onClick={() => {
        document.cookie = `${LOCALE_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
        router.refresh();
      }}
    >
      {next === "en" ? "English" : "日本語"}
    </button>
  );
}
