import Link from "next/link";
import { getTranslations } from "next-intl/server";

export default async function NotFound() {
  const t = await getTranslations("common");
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-3 p-6">
      <p className="text-[16px] font-semibold">{t("notFound")}</p>
      <Link href="/" className="text-accent underline">
        {t("home")}
      </Link>
    </div>
  );
}
