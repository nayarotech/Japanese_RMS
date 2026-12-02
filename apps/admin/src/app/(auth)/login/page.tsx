"use client";
/** Step 1 of 2: email + password. Errors never reveal whether an account exists or is locked. */
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense, useState } from "react";
import { Banner, Button, Field, TextInput } from "../../../components/ui";
import { ApiError, platformApi, safeNext, setCsrf } from "../../../lib/api";
import { field } from "../../../lib/forms";

function LoginForm() {
  const t = useTranslations("auth");
  const router = useRouter();
  const params = useSearchParams();
  const reason = params.get("reason");
  const next = safeNext(params.get("next"));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(form: HTMLFormElement) {
    const data = new FormData(form);
    setBusy(true);
    setError(null);
    try {
      const res = await platformApi.send<{ csrfToken: string }>(
        "POST",
        "/auth/login",
        {
          email: field(data, "email").trim(),
          password: field(data, "password"),
        },
        { authFlow: true },
      );
      setCsrf(res.csrfToken);
      router.push(`/login/mfa?next=${encodeURIComponent(next)}`);
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 429
          ? t("rateLimited")
          : err instanceof ApiError && err.status === 0
            ? t("network")
            : t("invalidCredentials"),
      );
      setBusy(false);
    }
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(e.currentTarget);
      }}
    >
      <h1 className="text-[18px] font-semibold">{t("signInTitle")}</h1>
      <p className="text-[12px] text-muted">{t("stepPassword")}</p>
      {reason === "expired" && <Banner tone="info">{t("sessionExpired")}</Banner>}
      {reason === "signed_out" && <Banner tone="ok">{t("signedOut")}</Banner>}
      {error && <Banner>{error}</Banner>}
      <Field label={t("email")} required>
        {({ id }) => (
          <TextInput id={id} name="email" type="email" autoComplete="username" required />
        )}
      </Field>
      <Field label={t("password")} required>
        {({ id }) => (
          <TextInput
            id={id}
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
        )}
      </Field>
      <Button type="submit" variant="primary" disabled={busy} className="w-full">
        {t("continue")}
      </Button>
    </form>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
