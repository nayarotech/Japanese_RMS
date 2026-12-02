"use client";
/**
 * Step 2 of 2: authenticator code (or a single-use recovery code). The password step created a short pending
 * session (5 minutes, 5 attempts); when it is gone the operator starts again from step 1.
 */
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense, useEffect, useState } from "react";
import { Banner, Button, Field, TextInput } from "../../../../components/ui";
import { ApiError, hasCsrf, platformApi, safeNext, setCsrf } from "../../../../lib/api";
import { field } from "../../../../lib/forms";

function MfaForm() {
  const t = useTranslations("auth");
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  const [mode, setMode] = useState<"code" | "recovery">("code");
  const [error, setError] = useState<string | null>(null);
  const [restart, setRestart] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!hasCsrf()) setRestart(true);
  }, []);

  async function submit(form: HTMLFormElement) {
    const value = field(new FormData(form), "factor").trim();
    setBusy(true);
    setError(null);
    try {
      const res = await platformApi.send<{ csrfToken: string }>(
        "POST",
        "/auth/mfa",
        mode === "code" ? { code: value } : { recoveryCode: value },
        { authFlow: true },
      );
      setCsrf(res.csrfToken);
      router.replace(next);
    } catch (err) {
      if (err instanceof ApiError && err.code === "mfa_already_verified") {
        router.replace(next);
        return;
      }
      if (err instanceof ApiError && (err.code === "unauthenticated" || err.code === "csrf_failed"))
        setRestart(true);
      else if (err instanceof ApiError && err.status === 429) setError(t("rateLimited"));
      else setError(mode === "code" ? t("invalidCode") : t("invalidRecoveryCode"));
      form.reset();
      setBusy(false);
    }
  }

  if (restart)
    return (
      <div className="space-y-4">
        <h1 className="text-[18px] font-semibold">{t("mfaTitle")}</h1>
        <Banner tone="info">{t("pendingExpired")}</Banner>
        <Link
          href={`/login?next=${encodeURIComponent(next)}`}
          className="block text-center text-[14px] font-medium text-accent underline"
        >
          {t("startAgain")}
        </Link>
      </div>
    );

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(e.currentTarget);
      }}
    >
      <h1 className="text-[18px] font-semibold">{t("mfaTitle")}</h1>
      <p className="text-[12px] text-muted">{t("stepMfa")}</p>
      {error && <Banner>{error}</Banner>}
      {mode === "code" ? (
        <Field label={t("authenticatorCode")} hint={t("authenticatorHint")} required>
          {({ id, describedBy }) => (
            <TextInput
              id={id}
              key="code"
              name="factor"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              aria-describedby={describedBy}
              required
              autoFocus
            />
          )}
        </Field>
      ) : (
        <Field label={t("recoveryCode")} hint={t("recoveryHint")} required>
          {({ id, describedBy }) => (
            <TextInput
              id={id}
              key="recovery"
              name="factor"
              autoComplete="off"
              maxLength={20}
              aria-describedby={describedBy}
              required
              autoFocus
            />
          )}
        </Field>
      )}
      <Button type="submit" variant="primary" disabled={busy} className="w-full">
        {t("verify")}
      </Button>
      <div className="flex items-center justify-between text-[13px]">
        <button
          type="button"
          className="text-accent underline"
          onClick={() => {
            setMode(mode === "code" ? "recovery" : "code");
            setError(null);
          }}
        >
          {mode === "code" ? t("useRecoveryCode") : t("useAuthenticator")}
        </button>
        <Link href="/login" className="text-muted underline">
          {t("startAgain")}
        </Link>
      </div>
    </form>
  );
}

export default function MfaPage() {
  return (
    <Suspense>
      <MfaForm />
    </Suspense>
  );
}
