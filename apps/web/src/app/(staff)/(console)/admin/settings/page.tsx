"use client";
/**
 * 設定 (Settings), Phase 3A. Restaurant and branch information, opening hours and special days, tax rates, receipt
 * display and operational preferences, for the branch of the current session (shown prominently; switching branch =
 * sign in again). Owners edit; managers view. The API enforces every rule and refuses stale saves (version conflict),
 * which the screen reports and reloads instead of overwriting.
 */
import type { RestaurantSettingsResponse } from "@restaurant-platform/contracts";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { LangToggle } from "../../../../../components/LangToggle";
import { PageHeader } from "../../../../../components/PageHeader";
import { Banner, Spinner } from "../../../../../components/ui";
import { HoursSection } from "../../../../../features/settings/HoursSection";
import {
  BranchSection,
  OtherSection,
  ReceiptSection,
  RestaurantSection,
} from "../../../../../features/settings/InfoSections";
import { HardwareSection } from "../../../../../features/settings/HardwareSection";
import { DemoDataSection } from "../../../../../features/settings/DemoDataSection";
import { PrintersSection } from "../../../../../features/settings/PrintersSection";
import { TaxSection } from "../../../../../features/settings/TaxSection";
import { useStaff } from "../../../../../features/staff/StaffProvider";
import { errorKey, staffApi } from "../../../../../lib/api";

const SECTIONS = [
  "restaurant",
  "branch",
  "hours",
  "tax",
  "receipt",
  "printers",
  "hardware",
  "other",
  "demo",
] as const;

export default function SettingsPage() {
  const t = useTranslations();
  const { can } = useStaff();
  const [s, setS] = useState<RestaurantSettingsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dirty = useRef(new Set<string>());
  const allowed = can("settings.view");

  const reload = useCallback(async () => {
    try {
      setS(await staffApi.get<RestaurantSettingsResponse>("/settings"));
      setError(null);
    } catch (err) {
      setError(t(errorKey(err)));
    }
  }, [t]);
  useEffect(() => {
    if (allowed) void reload();
  }, [allowed, reload]);

  // Unsaved changes: the browser asks before leaving or reloading the page.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty.current.size > 0) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  const onDirty = useCallback((section: string, isDirty: boolean) => {
    if (isDirty) dirty.current.add(section);
    else dirty.current.delete(section);
  }, []);

  if (!allowed)
    return (
      <>
        <PageHeader title={t("settings.title")} />
        <section className="p-6">
          <Banner>{t("errors.forbidden")}</Banner>
        </section>
      </>
    );

  return (
    <>
      <PageHeader title={t("settings.title")}>
        <LangToggle />
      </PageHeader>
      <section className="min-h-0 flex-1 overflow-y-auto bg-canvas p-4 sm:p-6">
        {error && (
          <div className="mb-4">
            <Banner>{error}</Banner>
          </div>
        )}
        {!s ? (
          !error && <Spinner label={t("common.loading")} />
        ) : (
          <div className="w-full space-y-5">
            <div
              className="rounded-[12px] border border-ink bg-white px-4 py-3 text-[15px]"
              data-testid="settings-branch"
            >
              {t("settings.editingBranch", { branch: s.branch.name })}
              <span className="block text-[12px] text-muted">{t("settings.switchBranchHint")}</span>
            </div>
            {!s.permissions.canManage && <Banner tone="info">{t("settings.viewOnly")}</Banner>}
            <nav aria-label={t("settings.sections")} className="flex flex-wrap gap-2">
              {SECTIONS.map((k) => (
                <a
                  key={k}
                  href={`#${k}`}
                  className="rounded-full border border-line bg-white px-3 py-1.5 text-[13px] font-medium text-ink-2 hover:bg-chip"
                >
                  {t(`settings.${k}.title`)}
                </a>
              ))}
            </nav>
            {/* Full width: sections side by side on wide screens. */}
            <div className="grid items-start gap-5 xl:grid-cols-2">
              <RestaurantSection s={s} reload={reload} onDirty={onDirty} />
              <BranchSection s={s} reload={reload} onDirty={onDirty} />
              <HoursSection s={s} reload={reload} onDirty={onDirty} />
              <TaxSection s={s} reload={reload} />
              <ReceiptSection s={s} reload={reload} onDirty={onDirty} />
              <PrintersSection canManage={s.permissions.canManage} />
              <HardwareSection canManage={s.permissions.canManage} />
              <OtherSection
                s={s}
                reload={reload}
                onDirty={onDirty}
                canStorefront={can("storefront.manage")}
              />
              <DemoDataSection canManage={s.permissions.canManage && can("menu.manage")} />
            </div>
          </div>
        )}
      </section>
    </>
  );
}
