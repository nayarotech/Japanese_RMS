"use client";
import type { LocationChoiceDto, StaffSessionInfo } from "@restaurant-platform/contracts";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { LangToggle } from "../../components/LangToggle";
import { Banner, Button } from "../../components/ui";
import { ApiError, errorKey, staffApi } from "../../lib/api";
import { type FormSubmitEvent, field } from "../../lib/forms";

const HOME_BY_ROLE: Record<string, string> = { kitchen: "/kitchen", waiter: "/floor" };

/**
 * Staff sign-in. A person who works at several branches (or restaurants) is asked which one to open: the server never
 * picks for them, and the session is bound to the chosen branch. Switching branch = sign out and sign in again.
 * The credentials stay in this component's memory only while the person chooses.
 */
export default function LoginPage() {
  const t = useTranslations();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<{
    email: string;
    password: string;
    locations: LocationChoiceDto[];
  } | null>(null);

  async function signIn(email: string, password: string, locationId?: string) {
    setBusy(true);
    setError(null);
    try {
      const me = await staffApi.send<StaffSessionInfo>("POST", "/auth/login", {
        email,
        password,
        ...(locationId ? { locationId } : {}),
      });
      setChoice(null);
      staffApi.setCsrf(me.csrfToken);
      router.replace(HOME_BY_ROLE[me.role] ?? "/tables");
    } catch (err) {
      if (err instanceof ApiError && err.code === "location_selection_required") {
        setChoice({
          email,
          password,
          locations: (err.details?.["locations"] as LocationChoiceDto[] | undefined) ?? [],
        });
        return;
      }
      setChoice(null);
      setError(
        err instanceof ApiError && err.code === "invalid_credentials"
          ? t("auth.invalid")
          : err instanceof ApiError && err.status === 429
            ? t("auth.rateLimited")
            : err instanceof ApiError && err.code === "no_location_access"
              ? t("auth.noAccess")
              : err instanceof ApiError && err.code === "tenant_inactive"
                ? t("activation.inactive")
                : t(errorKey(err)),
      );
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormSubmitEvent) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    void signIn(field(form, "email"), field(form, "password"));
  }

  return (
    <main className="flex min-h-full items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-4 rounded-[16px] border border-line bg-white p-6">
        <div className="flex items-center justify-between">
          <h1 className="text-[20px] font-bold">
            {choice ? t("auth.chooseBranch") : t("auth.title")}
          </h1>
          <LangToggle />
        </div>
        {error && <Banner>{error}</Banner>}
        {choice ? (
          <div className="space-y-3">
            <p className="text-[14px] text-ink-2">{t("auth.chooseBranchIntro")}</p>
            <ul className="space-y-2">
              {choice.locations.map((l) => (
                <li key={l.locationId}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void signIn(choice.email, choice.password, l.locationId)}
                    className="flex w-full items-center justify-between gap-3 rounded-[12px] border border-line px-4 py-3 text-left hover:bg-chip disabled:opacity-50"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-[15px] font-semibold">
                        {l.locationName}
                      </span>
                      <span className="block truncate text-[12px] text-muted">
                        {l.restaurantName}
                      </span>
                    </span>
                    <span className="shrink-0 rounded-full bg-chip px-2.5 py-0.5 text-[12px] font-semibold text-ink-2">
                      {t(`staffRoles.${l.role}`)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <Button className="h-11 w-full" disabled={busy} onClick={() => setChoice(null)}>
              {t("common.back")}
            </Button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <label className="block text-[14px] font-medium">
              {t("auth.email")}
              <input
                name="email"
                type="email"
                autoComplete="username"
                required
                className="mt-1 h-11 w-full rounded-[10px] border border-line px-3"
              />
            </label>
            <label className="block text-[14px] font-medium">
              {t("auth.password")}
              <input
                name="password"
                type="password"
                autoComplete="current-password"
                required
                className="mt-1 h-11 w-full rounded-[10px] border border-line px-3"
              />
            </label>
            <Button type="submit" variant="dark" disabled={busy} className="h-12 w-full">
              {t("auth.submit")}
            </Button>
          </form>
        )}
      </div>
    </main>
  );
}
