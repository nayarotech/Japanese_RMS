"use client";
/**
 * Password reset from a one-time link (issued by FORRES for owners in the pilot). Setting the new password signs the
 * account out everywhere; the person then signs in on the normal staff login.
 */
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { LangToggle } from "../../components/LangToggle";
import { Banner, Button, Spinner } from "../../components/ui";
import { ApiError, errorKey, staffApi } from "../../lib/api";
import { type FormSubmitEvent, field } from "../../lib/forms";
import { useLinkToken } from "../../lib/link-token";

const INPUT = "mt-1 h-11 w-full rounded-[10px] border border-line px-3";

export default function ResetPasswordPage() {
  const t = useTranslations();
  const token = useLinkToken();
  const [emailHint, setEmailHint] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (token === undefined) return;
    if (token === null) {
      setInvalid(true);
      return;
    }
    staffApi
      .send<{ emailHint: string }>("POST", "/public/password-reset/lookup", { token })
      .then((r) => {
        setEmailHint(r.emailHint);
      })
      .catch(() => {
        setInvalid(true);
      });
  }, [token]);

  async function submit(e: FormSubmitEvent) {
    e.preventDefault();
    if (!token) return;
    const form = new FormData(e.currentTarget);
    const password = field(form, "password");
    if (password !== field(form, "confirm")) {
      setError(t("activation.mismatch"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await staffApi.send("POST", "/public/password-reset/complete", { token, password });
      setDone(true);
    } catch (err) {
      if (err instanceof ApiError && err.code === "link_invalid") setInvalid(true);
      else if (err instanceof ApiError && err.code === "validation_failed")
        setError(t("activation.weakPassword"));
      else if (err instanceof ApiError && err.status === 429) setError(t("auth.rateLimited"));
      else setError(t(errorKey(err)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-full items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-4 rounded-[16px] border border-line bg-white p-6">
        <div className="flex items-center justify-between">
          <h1 className="text-[20px] font-bold">{t("passwordReset.title")}</h1>
          <LangToggle />
        </div>
        {invalid ? (
          <Banner>{t("passwordReset.invalid")}</Banner>
        ) : done ? (
          <>
            <Banner tone="ok">{t("passwordReset.done")}</Banner>
            <Link
              href="/login"
              className="flex h-12 w-full items-center justify-center rounded-[12px] bg-ink font-semibold text-white"
            >
              {t("passwordReset.toLogin")}
            </Link>
          </>
        ) : emailHint === null ? (
          <Spinner label={t("passwordReset.loading")} />
        ) : (
          <form onSubmit={(e) => void submit(e)} className="space-y-4">
            <p className="text-[14px] text-ink-2">
              {t("passwordReset.account", { email: emailHint })}
            </p>
            {error && <Banner>{error}</Banner>}
            <label className="block text-[14px] font-medium">
              {t("passwordReset.password")}
              <input
                name="password"
                type="password"
                autoComplete="new-password"
                minLength={12}
                maxLength={200}
                required
                aria-describedby="reset-hint"
                className={INPUT}
              />
              <span id="reset-hint" className="mt-1 block text-[12px] text-muted">
                {t("activation.passwordHint")}
              </span>
            </label>
            <label className="block text-[14px] font-medium">
              {t("passwordReset.confirm")}
              <input
                name="confirm"
                type="password"
                autoComplete="new-password"
                minLength={12}
                maxLength={200}
                required
                className={INPUT}
              />
            </label>
            <Button type="submit" variant="dark" disabled={busy} className="h-12 w-full">
              {t("passwordReset.submit")}
            </Button>
          </form>
        )}
      </div>
    </main>
  );
}
