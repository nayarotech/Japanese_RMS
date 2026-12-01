"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Dictionary } from "@/content";
import { localePath, type Locale } from "@/lib/site";

const TOPIC_VALUES = ["demo", "pricing", "qr", "online", "other"] as const;
const STORE_VALUES = ["1", "2-5", "6+"] as const;
type Field = "company" | "name" | "email" | "phone" | "message" | "consent";
/** FormData values are File | string | null; this form only has text fields. */
function text(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === "string" ? v : "";
}

type Status = "idle" | "sending" | "sent" | "validation" | "rate" | "not_configured" | "error";

/**
 * Inquiry / demo-request form. Posts JSON to /api/inquiry. It never claims success unless the server confirms the
 * inquiry was forwarded; when no destination is configured it says so plainly.
 */
export function InquiryForm({
  locale,
  t,
}: {
  locale: Locale;
  t: Dictionary["contactPage"]["form"];
}) {
  const id = useId();
  const [status, setStatus] = useState<Status>("idle");
  const [errors, setErrors] = useState<Partial<Record<Field, true>>>({});
  const [topics, setTopics] = useState<string[]>([]);
  const startedAt = useRef(0);
  const statusRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    startedAt.current = Date.now();
    const topic = new URLSearchParams(window.location.search).get("topic");
    if (topic && (TOPIC_VALUES as readonly string[]).includes(topic)) setTopics([topic]);
  }, []);

  useEffect(() => {
    if (status !== "idle" && status !== "sending") statusRef.current?.focus();
  }, [status]);

  function validate(fd: FormData): Partial<Record<Field, true>> {
    const e: Partial<Record<Field, true>> = {};
    const str = (k: string) => text(fd, k).trim();
    if (!str("company")) e.company = true;
    if (!str("name")) e.name = true;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str("email"))) e.email = true;
    if (!/^[0-9+\-() ]*$/.test(str("phone"))) e.phone = true;
    if (str("message").length > 2000) e.message = true;
    if (fd.get("consent") !== "on") e.consent = true;
    return e;
  }

  async function onSubmit(ev: { preventDefault(): void; currentTarget: HTMLFormElement }) {
    ev.preventDefault();
    if (status === "sending") return;
    const fd = new FormData(ev.currentTarget);
    const found = validate(fd);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      setStatus("validation");
      return;
    }
    setStatus("sending");
    const stores = text(fd, "stores");
    const payload = {
      company: text(fd, "company"),
      name: text(fd, "name"),
      email: text(fd, "email"),
      phone: text(fd, "phone"),
      ...(stores ? { stores } : {}),
      topics,
      message: text(fd, "message"),
      consent: true,
      locale,
      website: text(fd, "website"),
      startedAt: startedAt.current,
    };
    try {
      const res = await fetch("/api/inquiry", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        setStatus("sent");
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { error?: string; fields?: string[] };
      if (body.error === "validation") {
        const next: Partial<Record<Field, true>> = {};
        for (const f of body.fields ?? [])
          if (["company", "name", "email", "phone", "message", "consent"].includes(f))
            next[f as Field] = true;
        setErrors(next);
        setStatus("validation");
      } else if (body.error === "rate_limited") setStatus("rate");
      else if (body.error === "not_configured") setStatus("not_configured");
      else setStatus("error");
    } catch {
      setStatus("error");
    }
  }

  if (status === "sent") {
    return (
      <div
        ref={statusRef}
        tabIndex={-1}
        role="status"
        className="rounded-[20px] bg-ok-tint p-8 text-[16px] font-bold leading-[1.9] text-ok outline-none"
      >
        {t.success}
      </div>
    );
  }

  const message =
    status === "validation"
      ? t.errorValidation
      : status === "rate"
        ? t.errorRate
        : status === "not_configured"
          ? t.notConfigured
          : status === "error"
            ? t.errorGeneric
            : null;

  const inputCls = (bad?: boolean) =>
    `mt-2 block w-full rounded-[10px] border bg-white px-4 py-3 text-[16px] leading-[1.6] outline-none transition-[border-color,box-shadow] placeholder:text-subtle focus:border-ink focus:shadow-[0_0_0_3px_rgb(24_29_32/0.08)] ${
      bad ? "border-brand" : "border-line"
    }`;

  return (
    <form
      onSubmit={(e) => {
        void onSubmit(e);
      }}
      noValidate
      aria-describedby={message ? `${id}-status` : undefined}
      className="grid gap-6"
    >
      <div
        id={`${id}-status`}
        ref={statusRef}
        tabIndex={-1}
        role={status === "validation" ? "alert" : "status"}
        className={
          message
            ? "rounded-[12px] border border-brand/30 bg-brand-tint px-5 py-4 text-[14.5px] leading-[1.8] text-brand-dark outline-none"
            : "sr-only"
        }
      >
        {message}
      </div>

      <div className="grid gap-6 sm:grid-cols-2">
        <Labeled
          id={`${id}-company`}
          label={t.company}
          req={t.required}
          required
          error={errors.company ? t.fieldErrors.company : undefined}
        >
          <input
            id={`${id}-company`}
            name="company"
            autoComplete="organization"
            maxLength={120}
            aria-invalid={errors.company ?? undefined}
            aria-describedby={errors.company ? `${id}-company-err` : undefined}
            className={inputCls(errors.company)}
          />
        </Labeled>
        <Labeled
          id={`${id}-name`}
          label={t.name}
          req={t.required}
          required
          error={errors.name ? t.fieldErrors.name : undefined}
        >
          <input
            id={`${id}-name`}
            name="name"
            autoComplete="name"
            maxLength={80}
            aria-invalid={errors.name ?? undefined}
            aria-describedby={errors.name ? `${id}-name-err` : undefined}
            className={inputCls(errors.name)}
          />
        </Labeled>
        <Labeled
          id={`${id}-email`}
          label={t.email}
          req={t.required}
          required
          error={errors.email ? t.fieldErrors.email : undefined}
        >
          <input
            id={`${id}-email`}
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            maxLength={254}
            aria-invalid={errors.email ?? undefined}
            aria-describedby={errors.email ? `${id}-email-err` : undefined}
            className={inputCls(errors.email)}
          />
        </Labeled>
        <Labeled
          id={`${id}-phone`}
          label={t.phone}
          req={t.optional}
          error={errors.phone ? t.fieldErrors.phone : undefined}
        >
          <input
            id={`${id}-phone`}
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            maxLength={30}
            aria-invalid={errors.phone ?? undefined}
            aria-describedby={errors.phone ? `${id}-phone-err` : undefined}
            className={inputCls(errors.phone)}
          />
        </Labeled>
      </div>

      <fieldset>
        <legend className="text-[14px] font-bold">
          {t.stores} <span className="ml-1 text-[12px] font-medium text-muted">{t.optional}</span>
        </legend>
        <div className="mt-3 flex flex-wrap gap-2">
          {STORE_VALUES.map((v, i) => (
            <label key={v} className="cursor-pointer">
              <input type="radio" name="stores" value={v} className="peer sr-only" />
              <span className="inline-block rounded-full border border-line px-4 py-2 text-[14px] font-medium transition-colors peer-checked:border-ink peer-checked:bg-ink peer-checked:text-white peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand">
                {t.storesOptions[i]}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend className="text-[14px] font-bold">
          {t.topics} <span className="ml-1 text-[12px] font-medium text-muted">{t.optional}</span>
        </legend>
        <div className="mt-3 flex flex-wrap gap-2">
          {TOPIC_VALUES.map((v, i) => (
            <label key={v} className="cursor-pointer">
              <input
                type="checkbox"
                value={v}
                checked={topics.includes(v)}
                onChange={(e) =>
                  setTopics((cur) => (e.target.checked ? [...cur, v] : cur.filter((x) => x !== v)))
                }
                className="peer sr-only"
              />
              <span className="inline-block rounded-full border border-line px-4 py-2 text-[14px] font-medium transition-colors peer-checked:border-brand peer-checked:bg-brand-tint peer-checked:text-brand-dark peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand">
                {t.topicsOptions[i]}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <Labeled
        id={`${id}-message`}
        label={t.message}
        req={t.optional}
        error={errors.message ? t.fieldErrors.message : undefined}
      >
        <p id={`${id}-message-hint`} className="mt-1 text-[13px] leading-[1.7] text-muted">
          {t.messageHint}
        </p>
        <textarea
          id={`${id}-message`}
          name="message"
          rows={6}
          maxLength={2000}
          aria-invalid={errors.message ?? undefined}
          aria-describedby={`${id}-message-hint${errors.message ? ` ${id}-message-err` : ""}`}
          className={inputCls(errors.message)}
        />
      </Labeled>

      {/* Honeypot: off-screen and skipped by keyboard and assistive tech. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label>
          Website
          <input name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>

      <div>
        <label className="flex cursor-pointer items-start gap-3 text-[14.5px] leading-[1.7]">
          <input
            type="checkbox"
            name="consent"
            aria-invalid={errors.consent ?? undefined}
            aria-describedby={errors.consent ? `${id}-consent-err` : undefined}
            className="mt-1 size-[18px] shrink-0 accent-[var(--color-brand)]"
          />
          <span>
            <Link
              href={localePath(locale, "/privacy")}
              className="font-bold underline decoration-line underline-offset-4 hover:decoration-ink"
              target="_blank"
            >
              {t.consent}
            </Link>
            <span className="ml-2 text-[12px] font-medium text-brand">{t.required}</span>
          </span>
        </label>
        {errors.consent ? (
          <p id={`${id}-consent-err`} className="mt-2 text-[13px] text-brand">
            {t.fieldErrors.consent}
          </p>
        ) : null}
      </div>

      <div>
        <button
          type="submit"
          disabled={status === "sending"}
          className="btn btn-primary btn-lg w-full disabled:opacity-60 sm:w-auto sm:min-w-[240px]"
        >
          {status === "sending" ? t.sending : t.submit}
        </button>
      </div>
    </form>
  );
}

function Labeled({
  id,
  label,
  req,
  required = false,
  error,
  children,
}: {
  id: string;
  label: string;
  req: string;
  required?: boolean;
  error?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div>
      <label htmlFor={id} className="text-[14px] font-bold">
        {label}
        <span className={`ml-2 text-[12px] font-medium ${required ? "text-brand" : "text-muted"}`}>
          {req}
        </span>
      </label>
      {children}
      {error ? (
        <p id={`${id}-err`} className="mt-2 text-[13px] text-brand">
          {error}
        </p>
      ) : null}
    </div>
  );
}
