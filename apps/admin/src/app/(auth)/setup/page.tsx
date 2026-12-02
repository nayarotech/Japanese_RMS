"use client";
/**
 * First-time operator setup (or recovery) with the one-time code from the bootstrap CLI. The operator scans the
 * authenticator QR, chooses a password and proves the authenticator works; both factors activate together and the
 * recovery codes are shown exactly once. Nothing here is stored in the browser.
 */
import Link from "next/link";
import { useTranslations } from "next-intl";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { Banner, Button, Field, TextInput } from "../../../components/ui";
import { ApiError, platformApi } from "../../../lib/api";
import { field } from "../../../lib/forms";

interface Begin {
  operator: { email: string; displayName: string; role: string };
  totp: { secret: string; otpauthUri: string };
}

export default function SetupPage() {
  const t = useTranslations("setup");
  const [token, setToken] = useState("");
  const [begin, setBegin] = useState<Begin | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const fromLink = window.location.hash.replace(/^#/, "");
    if (fromLink) {
      window.history.replaceState(null, "", window.location.pathname);
      setToken(fromLink);
    }
  }, []);
  useEffect(() => {
    if (!begin) return;
    void QRCode.toDataURL(begin.totp.otpauthUri, { margin: 1, width: 192 }).then(setQr);
  }, [begin]);

  const fail = (err: unknown) => {
    setError(
      err instanceof ApiError && err.code === "setup_link_invalid"
        ? t("invalidCode")
        : err instanceof ApiError && err.code === "invalid_mfa_code"
          ? t("wrongCode")
          : err instanceof ApiError && err.code === "validation_failed"
            ? t("weakPassword")
            : err instanceof ApiError && err.status === 429
              ? t("rateLimited")
              : t("failed"),
    );
  };

  async function start(value: string) {
    setBusy(true);
    setError(null);
    try {
      setBegin(
        await platformApi.send<Begin>(
          "POST",
          "/auth/setup/begin",
          { token: value.trim() },
          { authFlow: true },
        ),
      );
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function complete(form: HTMLFormElement) {
    const data = new FormData(form);
    const password = field(data, "password");
    if (password !== field(data, "confirm")) {
      setError(t("mismatch"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await platformApi.send<{ recoveryCodes: string[] }>(
        "POST",
        "/auth/setup/complete",
        { token: token.trim(), password, code: field(data, "code").trim() },
        { authFlow: true },
      );
      setCodes(res.recoveryCodes);
      setToken("");
      setBegin(null);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  if (codes)
    return (
      <div className="space-y-4">
        <h1 className="text-[18px] font-semibold">{t("doneTitle")}</h1>
        <Banner tone="warn">{t("codesWarning")}</Banner>
        <ol
          className="grid grid-cols-2 gap-1 rounded-md border border-line bg-canvas p-3 font-mono text-[13px]"
          data-testid="recovery-codes"
        >
          {codes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ol>
        <Button
          size="sm"
          onClick={() => {
            void navigator.clipboard.writeText(codes.join("\n"));
          }}
        >
          {t("copyCodes")}
        </Button>
        <label className="flex items-start gap-2 text-[13px]">
          <input
            type="checkbox"
            checked={saved}
            onChange={(e) => {
              setSaved(e.target.checked);
            }}
            className="mt-1"
          />
          {t("savedConfirm")}
        </label>
        {saved ? (
          <Link
            href="/login"
            onClick={() => {
              setCodes(null);
            }}
            className="flex h-9 items-center justify-center rounded-md bg-accent text-[14px] font-medium text-white"
          >
            {t("toLogin")}
          </Link>
        ) : (
          <Button variant="primary" disabled className="w-full">
            {t("toLogin")}
          </Button>
        )}
      </div>
    );

  if (begin)
    return (
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void complete(e.currentTarget);
        }}
      >
        <h1 className="text-[18px] font-semibold">{t("enrolTitle")}</h1>
        <p className="text-[13px] text-ink-2">
          {t("for", { name: begin.operator.displayName, email: begin.operator.email })}
        </p>
        {error && <Banner>{error}</Banner>}
        <ol className="list-decimal space-y-2 pl-5 text-[13px] text-ink-2">
          <li>{t("scan")}</li>
        </ol>
        {qr && (
          <img
            src={qr}
            alt={t("qrAlt")}
            width={192}
            height={192}
            className="mx-auto rounded border border-line"
          />
        )}
        <div>
          <p className="text-[12px] text-muted">{t("manualKey")}</p>
          <p className="font-mono text-[13px] break-all" data-testid="totp-secret">
            {begin.totp.secret}
          </p>
        </div>
        <Field label={t("password")} hint={t("passwordHint")} required>
          {({ id, describedBy }) => (
            <TextInput
              id={id}
              name="password"
              type="password"
              autoComplete="new-password"
              minLength={12}
              maxLength={200}
              aria-describedby={describedBy}
              required
            />
          )}
        </Field>
        <Field label={t("confirm")} required>
          {({ id }) => (
            <TextInput
              id={id}
              name="confirm"
              type="password"
              autoComplete="new-password"
              minLength={12}
              maxLength={200}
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
        <Button type="submit" variant="primary" disabled={busy} className="w-full">
          {t("finish")}
        </Button>
      </form>
    );

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void start(token);
      }}
    >
      <h1 className="text-[18px] font-semibold">{t("title")}</h1>
      <p className="text-[13px] text-muted">{t("intro")}</p>
      {error && <Banner>{error}</Banner>}
      <Field label={t("setupCode")} required>
        {({ id }) => (
          <TextInput
            id={id}
            value={token}
            onChange={(e) => {
              setToken(e.target.value);
            }}
            autoComplete="off"
            spellCheck={false}
            required
          />
        )}
      </Field>
      <Button
        type="submit"
        variant="primary"
        disabled={busy || token.trim().length === 0}
        className="w-full"
      >
        {t("start")}
      </Button>
    </form>
  );
}
