"use client";
/**
 * Owner-only reopen of a closed day: a mandatory reason and the owner's password typed again (re-authentication,
 * rate-limited and audited by the API, including failed attempts). The close being reopened is named by its number,
 * so a stale screen cannot reopen a newer close. Earlier close records are never changed.
 */
import type { DailySalesViewDto } from "@restaurant-platform/contracts";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Banner, Button, Dialog } from "../../components/ui";
import { ApiError, staffApi } from "../../lib/api";
import { INPUT, TEXTAREA } from "../settings/common";
import { salesError } from "./shared";

export function ReopenDialog({
  view,
  onCancel,
  onReopened,
  onStale,
}: {
  view: DailySalesViewDto;
  onCancel: () => void;
  onReopened: () => void;
  onStale: (message: string) => void;
}) {
  const t = useTranslations();
  const [reason, setReason] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const closeNo = view.closes.at(-1)?.closeNo ?? 0;
  const ready = reason.trim() !== "" && password !== "";

  async function submit() {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await staffApi.send("POST", `/business-days/${view.businessDate}/reopen`, {
        closeNo,
        reason: reason.trim(),
        password,
      });
      onReopened();
    } catch (err) {
      setPassword("");
      if (
        err instanceof ApiError &&
        (err.code === "close_changed" || err.code === "business_day_not_closed")
      ) {
        onStale(salesError(t, err));
        return;
      }
      setError(salesError(t, err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={t("sales.reopen.title")} onClose={() => !busy && onCancel()}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="rounded-[10px] bg-amber-50 px-3 py-2 text-[13px] font-medium text-amber-900">
          {t("sales.reopen.warning")}
        </p>
        {error && <Banner>{error}</Banner>}
        <label className="block text-[14px] font-medium">
          {t("sales.reopen.reason")}
          <textarea
            name="reopenReason"
            rows={3}
            maxLength={500}
            required
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className={TEXTAREA}
          />
        </label>
        <label className="block text-[14px] font-medium">
          {t("sales.reopen.password")}
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={INPUT}
          />
        </label>
        <div className="grid grid-cols-2 gap-2 pt-1">
          <Button className="h-12" onClick={onCancel} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="brand" className="h-12" disabled={busy || !ready}>
            {t("sales.reopen.submit")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
