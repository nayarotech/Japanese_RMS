"use client";
/** Shared pieces of the Settings screen: section card, labelled field, save handling with conflict detection. */
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { Banner, Button } from "../../components/ui";
import { ApiError, errorKey } from "../../lib/api";

export const INPUT =
  "mt-1 h-11 w-full rounded-[10px] border border-line bg-white px-3 disabled:bg-chip disabled:text-ink-2";
export const TEXTAREA =
  "mt-1 w-full rounded-[10px] border border-line bg-white px-3 py-2 disabled:bg-chip disabled:text-ink-2";

export function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-h`}
      className="scroll-mt-4 space-y-4 rounded-[16px] border border-line bg-white p-4 sm:p-6"
    >
      <div>
        <h2 id={`${id}-h`} className="text-[18px] font-bold">
          {title}
        </h2>
        {description && <p className="mt-1 text-[13px] text-muted">{description}</p>}
      </div>
      {children}
    </section>
  );
}

export function Field({
  label,
  hint,
  optional,
  children,
}: {
  label: string;
  hint?: string;
  optional?: boolean;
  children: ReactNode;
}) {
  const t = useTranslations("settings");
  return (
    <label className="block text-[14px] font-medium">
      {label}
      {optional && <span className="ml-1 text-[12px] font-normal text-muted">{t("optional")}</span>}
      {children}
      {hint && <span className="mt-1 block text-[12px] font-normal text-muted">{hint}</span>}
    </label>
  );
}

export function ReadOnly({
  label,
  value,
  note,
}: {
  label: string;
  value: ReactNode;
  note?: string;
}) {
  return (
    <div className="text-[14px]">
      <p className="font-medium">{label}</p>
      <p className="mt-1 rounded-[10px] bg-chip px-3 py-2.5 text-ink-2">{value}</p>
      {note && <p className="mt-1 text-[12px] text-muted">{note}</p>}
    </div>
  );
}

/**
 * Runs one save. A version conflict (someone else saved first) reloads the current values instead of overwriting
 * them, and says so. Returns true when the save succeeded.
 */
export function useSave(reload: () => Promise<void>, onDirty: (dirty: boolean) => void) {
  const t = useTranslations();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error" | "info"; text: string } | null>(
    null,
  );
  async function save(fn: () => Promise<unknown>, done = t("settings.saved")): Promise<boolean> {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
      onDirty(false);
      await reload();
      setMessage({ tone: "ok", text: done });
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.code === "version_conflict") {
        onDirty(false);
        await reload();
        setMessage({ tone: "error", text: t("settings.conflict") });
      } else if (err instanceof ApiError && err.status === 400) {
        const problem = err.details?.["hours"];
        setMessage({
          tone: "error",
          text:
            typeof problem === "string"
              ? t(`settings.hours.problems.${problem}`)
              : t("settings.invalid"),
        });
      } else if (err instanceof ApiError && err.status === 409) {
        const known = [
          "special_day_exists",
          "tax_rate_exists",
          "tax_rate_protected",
          "tax_rate_in_use",
        ];
        setMessage({
          tone: "error",
          text: known.includes(err.code) ? t(`settings.errors.${err.code}`) : t(errorKey(err)),
        });
      } else if (err instanceof ApiError && err.code === "restaurant_wide_permission_required") {
        setMessage({ tone: "error", text: t("settings.errors.restaurantWide") });
      } else {
        setMessage({ tone: "error", text: t(errorKey(err)) });
      }
      return false;
    } finally {
      setBusy(false);
    }
  }
  const banner = message && <Banner tone={message.tone}>{message.text}</Banner>;
  return { busy, save, banner };
}

export function SaveBar({ busy, disabled }: { busy: boolean; disabled?: boolean }) {
  const t = useTranslations("settings");
  return (
    <div className="flex justify-end">
      <Button type="submit" variant="dark" className="h-11 px-6" disabled={busy || disabled}>
        {t("save")}
      </Button>
    </div>
  );
}
