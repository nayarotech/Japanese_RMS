"use client";
/**
 * 呼び出し alerts: tables whose guests pressed "call staff", oldest first, with how long they have waited and a
 * "対応する" (acknowledge) button. Acknowledging clears the call for every staff screen (realtime refresh).
 */
import { useTranslations } from "next-intl";
import { useState } from "react";
import { errorKey, staffApi } from "../../lib/api";

export interface StaffCall {
  tableSessionId: string;
  tableName: string;
  staffCalledAt: string;
}

export function StaffCalls({
  calls,
  nowMs,
  onDone,
}: {
  calls: StaffCall[];
  nowMs: number;
  onDone?: () => void;
}) {
  const t = useTranslations("staffCall");
  const tc = useTranslations();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (calls.length === 0) return null;
  const sorted = [...calls].sort((a, b) => a.staffCalledAt.localeCompare(b.staffCalledAt));

  async function ack(id: string) {
    setBusy(id);
    setError(null);
    try {
      await staffApi.send("POST", `/sessions/${id}/staff-call/ack`);
    } catch (err) {
      setError(tc(errorKey(err)));
    } finally {
      setBusy(null);
      onDone?.();
    }
  }

  return (
    <section role="alert" aria-label={t("title")} className="space-y-1.5">
      {sorted.map((c) => {
        const minutes = Math.max(0, Math.floor((nowMs - Date.parse(c.staffCalledAt)) / 60_000));
        return (
          <div
            key={c.tableSessionId}
            className="flex items-center gap-3 rounded-[12px] bg-brand px-4 py-2.5 text-white shadow-sm shadow-brand/30"
          >
            <span
              aria-hidden
              className="size-2.5 rounded-full bg-white motion-safe:animate-pulse"
            />
            <p className="min-w-0 flex-1 text-[15px] font-bold">
              {t("calling", { table: c.tableName })}
              <span className="ml-2 text-[12px] font-semibold text-white/85">
                {t("waited", { minutes })}
              </span>
            </p>
            <button
              type="button"
              disabled={busy === c.tableSessionId}
              onClick={() => void ack(c.tableSessionId)}
              className="h-9 shrink-0 rounded-full bg-white px-4 text-[13px] font-bold text-brand-dark disabled:opacity-60"
            >
              {t("ack")}
            </button>
          </div>
        );
      })}
      {error && <p className="text-[12px] font-semibold text-brand-dark">{error}</p>}
    </section>
  );
}
