import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { LangToggle } from "../../components/LangToggle";

export default async function AuthLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations("app");
  return (
    <div className="flex min-h-full flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-5 flex items-center justify-between">
          <div>
            <p className="text-[16px] font-semibold text-ink">{t("name")}</p>
            <p className="text-[12px] text-muted">{t("tagline")}</p>
          </div>
          <LangToggle className="text-ink-2" />
        </div>
        <div className="rounded-lg border border-line bg-panel p-6 shadow-sm">{children}</div>
        <p className="mt-4 text-center text-[11px] text-muted">{t("restricted")}</p>
      </div>
    </div>
  );
}
