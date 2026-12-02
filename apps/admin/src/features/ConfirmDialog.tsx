"use client";
/**
 * Confirmation with a required reason (3–500 characters, stored in the platform audit) and, for the most destructive
 * actions, type-to-confirm. Step-up re-authentication, when the server requires it, is requested automatically.
 */
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { Banner, Button, Dialog, Field, TextArea, TextInput } from "../components/ui";
import { ApiError } from "../lib/api";
import { field } from "../lib/forms";

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  danger = false,
  confirmText,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  /** When set, the operator must type exactly this text (e.g. the restaurant name). */
  confirmText?: string | undefined;
  onClose: () => void;
  onConfirm: (input: { reason: string; typed: string }) => Promise<void>;
}) {
  const t = useTranslations("confirm");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState("");

  async function submit(form: HTMLFormElement) {
    const reason = field(new FormData(form), "reason").trim();
    setBusy(true);
    setError(null);
    try {
      await onConfirm({ reason, typed: typed.trim() });
      setTyped("");
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === "reauth_required"
          ? t("reauthCancelled")
          : err instanceof ApiError && err.code === "confirmation_mismatch"
            ? t("mismatch")
            : err instanceof ApiError && err.code === "invalid_status"
              ? t("invalidStatus")
              : err instanceof ApiError && err.status === 403
                ? t("forbidden")
                : t("failed"),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} title={title} onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(e.currentTarget);
        }}
      >
        <div className="text-[13px] text-ink-2">{description}</div>
        {error && <Banner>{error}</Banner>}
        <Field label={t("reason")} hint={t("reasonHint")} required>
          {({ id, describedBy }) => (
            <TextArea
              id={id}
              name="reason"
              rows={3}
              minLength={3}
              maxLength={500}
              aria-describedby={describedBy}
              required
            />
          )}
        </Field>
        {confirmText !== undefined && (
          <Field label={t("typeToConfirm", { text: confirmText })} required>
            {({ id }) => (
              <TextInput
                id={id}
                value={typed}
                onChange={(e) => {
                  setTyped(e.target.value);
                }}
                autoComplete="off"
                required
              />
            )}
          </Field>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button onClick={onClose}>{t("cancel")}</Button>
          <Button
            type="submit"
            variant={danger ? "danger" : "primary"}
            disabled={busy || (confirmText !== undefined && typed.trim() !== confirmText.trim())}
          >
            {confirmLabel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
