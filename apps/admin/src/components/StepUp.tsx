"use client";
/**
 * Step-up re-authentication (server rule: password + TOTP within the last 10 minutes for suspend/reactivate, plan
 * and subscription changes, and owner access changes). The API answers 403 reauth_required; this provider asks for
 * both factors, calls POST /auth/reauth and lets the client repeat the original request once.
 */
import { useTranslations } from "next-intl";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, platformApi, setStepUpHandler } from "../lib/api";
import { Banner, Button, Dialog, Field, TextInput } from "./ui";
import { field } from "../lib/forms";

export function StepUpProvider({ children }: { children: ReactNode }) {
  const t = useTranslations("stepUp");
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  const ask = useCallback(
    () =>
      new Promise<boolean>((resolve) => {
        resolver.current = resolve;
        setError(null);
        setOpen(true);
      }),
    [],
  );
  useEffect(() => {
    setStepUpHandler(ask);
    return () => {
      setStepUpHandler(null);
    };
  }, [ask]);

  const finish = (ok: boolean) => {
    setOpen(false);
    resolver.current?.(ok);
    resolver.current = null;
  };

  async function submit(form: HTMLFormElement) {
    const data = new FormData(form);
    setBusy(true);
    setError(null);
    try {
      await platformApi.send("POST", "/auth/reauth", {
        password: field(data, "password"),
        code: field(data, "code").trim(),
      });
      form.reset();
      finish(true);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 429 ? t("rateLimited") : t("invalid"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {children}
      <Dialog
        open={open}
        title={t("title")}
        onClose={() => {
          if (open) finish(false);
        }}
      >
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(e.currentTarget);
          }}
        >
          <p className="text-[13px] text-muted">{t("explain")}</p>
          {error && <Banner>{error}</Banner>}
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
          <Field label={t("code")} required>
            {({ id }) => (
              <TextInput
                id={id}
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
              />
            )}
          </Field>
          <div className="flex justify-end gap-2 pt-1">
            <Button onClick={() => finish(false)}>{t("cancel")}</Button>
            <Button type="submit" variant="primary" disabled={busy}>
              {t("confirm")}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
