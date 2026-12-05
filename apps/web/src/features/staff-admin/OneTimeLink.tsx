"use client";
/**
 * A one-time link (activation or password reset) shown to the owner exactly once. Held in React state only: never
 * written to storage, analytics or the console; it is gone when the owner leaves the page. Copy uses the Clipboard
 * API, and "Copied" refers to THIS link only (a newly issued link starts as "Copy" again).
 */
import { useLocale, useTranslations } from "next-intl";
import { useId, useState } from "react";
import { Button } from "../../components/ui";
import { formatDateTime } from "../../lib/format";

export function OneTimeLink({
  label,
  url,
  expiresAt,
  note,
}: {
  label: string;
  url: string;
  expiresAt: string;
  note?: string;
}) {
  const t = useTranslations("staffAdmin.link");
  const locale = useLocale();
  const id = useId();
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const copied = copiedUrl === url;
  return (
    <div
      className="space-y-2 rounded-[12px] border border-amber-300 bg-amber-50 p-4"
      data-testid="one-time-link"
    >
      <label htmlFor={id} className="block text-[14px] font-semibold text-amber-900">
        {label}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          readOnly
          value={url}
          onFocus={(e) => e.currentTarget.select()}
          className="h-11 min-w-0 flex-1 rounded-[10px] border border-line bg-white px-3 font-mono text-[12px]"
        />
        <Button
          variant="dark"
          className="h-11 shrink-0 px-4"
          onClick={() => {
            navigator.clipboard.writeText(url).then(
              () => {
                setCopyFailed(false);
                setCopiedUrl(url);
              },
              () => setCopyFailed(true),
            );
          }}
        >
          {copied ? t("copied") : t("copy")}
        </Button>
      </div>
      {copyFailed && <p className="text-[12px] text-brand-dark">{t("copyFailed")}</p>}
      <p className="text-[12px] text-amber-900">
        {t("onceOnly", { at: formatDateTime(expiresAt, locale) })}
      </p>
      {note && <p className="text-[12px] text-ink-2">{note}</p>}
    </div>
  );
}
