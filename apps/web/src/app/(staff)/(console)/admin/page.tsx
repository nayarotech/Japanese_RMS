"use client";
/** "Manage" entry: opens the first setup screen this person may use (the tabs are on every Manage page). */
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Spinner } from "../../../../components/ui";
import { useStaff } from "../../../../features/staff/StaffProvider";
import { manageTabsFor } from "../../../../features/staff/nav";

export default function ManageEntryPage() {
  const t = useTranslations();
  const router = useRouter();
  const { can, hasFeature } = useStaff();
  const first = manageTabsFor({ can, hasFeature })[0]?.href ?? null;

  useEffect(() => {
    if (first) router.replace(first);
  }, [first, router]);

  if (first) return <Spinner label={t("common.loading")} />;
  return (
    <section className="flex flex-1 items-center justify-center bg-canvas p-6">
      <p className="rounded-[12px] border border-line bg-white px-6 py-5 text-[15px] text-ink-2">
        {t("nav.noAccess")}
      </p>
    </section>
  );
}
