"use client";
/**
 * Owner (and later staff) account activation from a one-time invitation link. New email: choose a password.
 * Existing account: confirm it with its current password (the invitation only adds the restaurant).
 * Afterwards the person signs in on the normal staff login: there is no separate owner login.
 */
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { LangToggle } from "../../components/LangToggle";
import { Banner, Button, Spinner } from "../../components/ui";
import { ApiError, errorKey, staffApi } from "../../lib/api";
import { type FormSubmitEvent, field } from "../../lib/forms";
import { useLinkToken } from "../../lib/link-token";

interface InvitationView {
  restaurantName: string;
  branchName: string;
  email: string;
  role: "owner" | "manager" | "cashier" | "waiter" | "kitchen";
  displayName: string | null;
  accountExists: boolean;
}

const INPUT = "mt-1 h-11 w-full rounded-[10px] border border-line px-3";

export default function InvitePage() {
  const t = useTranslations();
  const token = useLinkToken();
  const [view, setView] = useState<InvitationView | null>(null);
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
      .send<InvitationView>("POST", "/public/invitations/lookup", { token })
      .then(setView)
      .catch(() => {
        setInvalid(true);
      });
  }, [token]);

  function message(err: unknown): string {
    if (!(err instanceof ApiError)) return t(errorKey(err));
    if (err.code === "link_invalid") return t("activation.invalid");
    if (err.code === "invalid_credentials") return t("activation.wrongPassword");
    if (err.code === "already_member") return t("activation.alreadyMember");
    if (err.code === "tenant_inactive") return t("activation.inactive");
    if (err.code === "validation_failed") return t("activation.weakPassword");
    if (err.status === 429) return t("auth.rateLimited");
    return t(errorKey(err));
  }

  async function submit(e: FormSubmitEvent) {
    e.preventDefault();
    if (!token || !view) return;
    const form = new FormData(e.currentTarget);
    const password = field(form, "password");
    if (!view.accountExists && password !== field(form, "confirm")) {
      setError(t("activation.mismatch"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const displayName = field(form, "displayName");
      await staffApi.send("POST", "/public/invitations/accept", {
        token,
        password,
        ...(displayName ? { displayName } : {}),
      });
      setDone(true);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-full items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-4 rounded-[16px] border border-line bg-white p-6">
        <div className="flex items-center justify-between">
          <h1 className="text-[20px] font-bold">{t("activation.title")}</h1>
          <LangToggle />
        </div>
        {invalid ? (
          <Banner>{t("activation.invalid")}</Banner>
        ) : done ? (
          <>
            <Banner tone="ok">{t("activation.done")}</Banner>
            <Link
              href="/login"
              className="flex h-12 w-full items-center justify-center rounded-[12px] bg-ink font-semibold text-white"
            >
              {t("activation.toLogin")}
            </Link>
          </>
        ) : !view ? (
          <Spinner label={t("activation.loading")} />
        ) : (
          <form onSubmit={(e) => void submit(e)} className="space-y-4">
            <p className="text-[14px] text-ink-2">
              {view.accountExists
                ? t("activation.existingIntro", { restaurant: view.restaurantName })
                : t("activation.intro", {
                    restaurant: view.restaurantName,
                    branch: view.branchName,
                    role: t(`activation.roles.${view.role}`),
                  })}
            </p>
            {error && <Banner>{error}</Banner>}
            <div className="text-[14px]">
              <span className="font-medium">{t("activation.email")}</span>
              <p className="mt-1 break-all text-ink-2">{view.email}</p>
            </div>
            {view.accountExists ? (
              <label className="block text-[14px] font-medium">
                {t("activation.currentPassword")}
                <input
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  className={INPUT}
                />
              </label>
            ) : (
              <>
                <label className="block text-[14px] font-medium">
                  {t("activation.displayName")}
                  <input
                    name="displayName"
                    type="text"
                    autoComplete="name"
                    maxLength={80}
                    defaultValue={view.displayName ?? ""}
                    className={INPUT}
                  />
                </label>
                <label className="block text-[14px] font-medium">
                  {t("activation.password")}
                  <input
                    name="password"
                    type="password"
                    autoComplete="new-password"
                    minLength={12}
                    maxLength={200}
                    required
                    aria-describedby="password-hint"
                    className={INPUT}
                  />
                  <span id="password-hint" className="mt-1 block text-[12px] text-muted">
                    {t("activation.passwordHint")}
                  </span>
                </label>
                <label className="block text-[14px] font-medium">
                  {t("activation.confirm")}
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
              </>
            )}
            <Button type="submit" variant="dark" disabled={busy} className="h-12 w-full">
              {t("activation.submit")}
            </Button>
          </form>
        )}
      </div>
    </main>
  );
}
