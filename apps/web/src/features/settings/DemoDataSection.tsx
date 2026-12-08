"use client";
/**
 * Demo data: a complete, realistic demo menu for this branch (categories, dishes with photos and ja/en text, tags,
 * allergens, option groups, a lunch menu with lunch prices, 食べ放題 / 飲み放題 plans and, for a branch with almost
 * no tables, a table layout). Two ways: "Add" puts it next to the current menu; "Fresh start" clears the branch's
 * menu first (dishes with sales history are archived, never lost; orders, sales, tables and settings stay). Additive only; it seeds once per branch, and pressing it again only adds photos the demo dishes are missing. Not available in production.
 */
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Banner, Button, ConfirmButton } from "../../components/ui";
import { ApiError, errorKey, staffApi } from "../../lib/api";
import { Section } from "./common";

interface Result {
  alreadyPresent?: boolean;
  categories: number;
  items: number;
  photos: number;
  optionGroups: number;
  plans: number;
  menus: number;
  tables: number;
  reset?: { deletedItems: number; archivedItems: number } | null;
}

export function DemoDataSection({ canManage }: { canManage: boolean }) {
  const t = useTranslations("settings.demo");
  const tc = useTranslations();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function seed(mode: "add" | "fresh") {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await staffApi.send<Result>("POST", "/settings/demo-data", { mode }));
    } catch (err) {
      const code = err instanceof ApiError ? err.code : null;
      setError(
        code === "demo_data_present"
          ? t("alreadyPresent")
          : code === "open_tables"
            ? t("openTables")
            : tc(errorKey(err)),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section id="demo" title={t("title")} description={t("description")}>
      <ul className="grid gap-x-6 gap-y-1 text-[13px] text-ink-2 sm:grid-cols-2">
        {(["menu", "options", "lunch", "plans", "tables"] as const).map((k) => (
          <li key={k} className="flex gap-2">
            <span aria-hidden className="text-brand">
              ✓
            </span>
            {t(`includes.${k}`)}
          </li>
        ))}
      </ul>
      {result?.alreadyPresent && (
        <Banner tone="ok">{t("photosCompleted", { photos: result.photos })}</Banner>
      )}
      {result && !result.alreadyPresent && (
        <Banner tone="ok">
          {t("done", {
            items: result.items,
            photos: result.photos,
            categories: result.categories,
            plans: result.plans,
            tables: result.tables,
          })}
          {result.reset &&
            " " +
              t("resetDone", {
                deleted: result.reset.deletedItems,
                archived: result.reset.archivedItems,
              })}
        </Banner>
      )}
      {error && <Banner>{error}</Banner>}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-3 rounded-[12px] border border-line p-4">
          <div className="flex-1">
            <p className="text-[15px] font-bold">{t("addTitle")}</p>
            <p className="mt-1 text-[13px] text-ink-2">{t("addBody")}</p>
          </div>
          {canManage ? (
            <ConfirmButton
              variant="dark"
              className="h-11 px-5"
              label={busy ? t("adding") : t("button")}
              message={t("confirm")}
              confirmLabel={t("button")}
              cancelLabel={tc("common.cancel")}
              onConfirm={() => void seed("add")}
            />
          ) : (
            <Button className="h-11 px-5" disabled>
              {t("button")}
            </Button>
          )}
        </div>
        <div className="flex flex-col gap-3 rounded-[12px] border border-brand/40 bg-brand-tint/40 p-4">
          <div className="flex-1">
            <p className="text-[15px] font-bold">{t("freshTitle")}</p>
            <p className="mt-1 text-[13px] text-ink-2">{t("freshBody")}</p>
          </div>
          {canManage ? (
            <ConfirmButton
              variant="brand"
              className="h-11 px-5"
              label={busy ? t("adding") : t("freshButton")}
              message={t("freshConfirm")}
              confirmLabel={t("freshButton")}
              cancelLabel={tc("common.cancel")}
              onConfirm={() => void seed("fresh")}
            />
          ) : (
            <Button className="h-11 px-5" disabled>
              {t("freshButton")}
            </Button>
          )}
        </div>
      </div>
      <p className="text-[12px] text-muted">{t("note")}</p>
    </Section>
  );
}
