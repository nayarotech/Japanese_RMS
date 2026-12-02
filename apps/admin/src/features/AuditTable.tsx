"use client";
/** Read-only audit rows (no edit/delete exists). Values are rendered as text; tokens never reach this view. */
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Fragment, useState } from "react";
import { DataTable, StatusBadge, td, th } from "../components/ui";
import { formatDateTime } from "../lib/format";
import type { AuditEvent } from "../lib/types";

/** Message keys cannot contain dots (next-intl nesting): platform.restaurant.created -> platform_restaurant_created. */
export const key = (action: string) => action.replaceAll(".", "_");

export function actorOf(e: AuditEvent, t: (key: string) => string): string {
  if (e.operator) return e.operator.displayName ?? e.operator.email ?? e.operator.id;
  if (e.actorType === "cli") return `${t("actor.cli")} (${e.actorLabel ?? ""})`;
  return t(`actor.${e.actorType}`);
}

export function AuditTable({
  events,
  showRestaurant = true,
}: {
  events: AuditEvent[];
  showRestaurant?: boolean;
}) {
  const t = useTranslations("audit");
  const locale = useLocale();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <DataTable label={t("tableLabel")}>
      <thead>
        <tr>
          <th className={th}>{t("when")}</th>
          <th className={th}>{t("who")}</th>
          <th className={th}>{t("action")}</th>
          <th className={th}>{t("outcome")}</th>
          {showRestaurant && <th className={th}>{t("restaurant")}</th>}
          <th className={th}>{t("reason")}</th>
          <th className={th}>
            <span className="sr-only">{t("details")}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {events.map((e) => (
          <Fragment key={e.id}>
            <tr>
              <td className={`${td} whitespace-nowrap`}>{formatDateTime(e.createdAt, locale)}</td>
              <td className={td}>{actorOf(e, t)}</td>
              <td className={td}>
                <span>
                  {t.has(`actions.${key(e.action)}`) ? t(`actions.${key(e.action)}`) : e.action}
                </span>
                <span className="block font-mono text-[11px] text-muted">{e.action}</span>
              </td>
              <td className={td}>
                <StatusBadge status={e.outcome} />
              </td>
              {showRestaurant && (
                <td className={td}>
                  {e.tenant ? (
                    <Link className="text-accent underline" href={`/restaurants/${e.tenant.id}`}>
                      {e.tenant.name ?? e.tenant.id.slice(0, 8)}
                    </Link>
                  ) : (
                    "—"
                  )}
                </td>
              )}
              <td className={`${td} max-w-[16rem] break-words`}>{e.reason ?? "—"}</td>
              <td className={td}>
                {(e.before ?? e.after) && (
                  <button
                    type="button"
                    className="text-[12px] text-accent underline"
                    aria-expanded={open === e.id}
                    onClick={() => {
                      setOpen(open === e.id ? null : e.id);
                    }}
                  >
                    {t("details")}
                  </button>
                )}
              </td>
            </tr>
            {open === e.id && (
              <tr>
                <td
                  colSpan={showRestaurant ? 7 : 6}
                  className="border-b border-line-soft bg-canvas px-3 py-2"
                >
                  <div className="grid gap-2 md:grid-cols-2">
                    <div>
                      <p className="text-[11px] font-semibold text-muted">{t("before")}</p>
                      <pre className="font-mono text-[11px] break-all whitespace-pre-wrap">
                        {e.before ? JSON.stringify(e.before, null, 2) : "—"}
                      </pre>
                    </div>
                    <div>
                      <p className="text-[11px] font-semibold text-muted">{t("after")}</p>
                      <pre className="font-mono text-[11px] break-all whitespace-pre-wrap">
                        {e.after ? JSON.stringify(e.after, null, 2) : "—"}
                      </pre>
                    </div>
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-muted">
                    {t("requestId")}: {e.requestId ?? "—"}
                  </p>
                </td>
              </tr>
            )}
          </Fragment>
        ))}
      </tbody>
    </DataTable>
  );
}
