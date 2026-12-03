"use client";
/**
 * Admin console UI primitives. Restrained and dense on purpose (operations tool): one accent colour, hairline
 * borders, no decorative effects. Every colour comes from the theme tokens in globals.css.
 */
import { useTranslations } from "next-intl";
import {
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

type Variant = "primary" | "secondary" | "danger" | "ghost";
const VARIANTS: Record<Variant, string> = {
  primary: "bg-accent text-white hover:bg-accent-hover border border-accent",
  secondary: "bg-panel text-ink-2 border border-line hover:bg-canvas",
  danger: "bg-danger text-white border border-danger hover:opacity-90",
  ghost: "bg-transparent text-ink-2 border border-transparent hover:bg-line-soft",
};

export function Button({
  variant = "secondary",
  size = "md",
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md" }) {
  return (
    <button
      type="button"
      {...props}
      className={`inline-flex items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        size === "sm" ? "h-8 px-3 text-[13px]" : "h-9 px-4 text-[14px]"
      } ${VARIANTS[variant]} ${className}`}
    />
  );
}

export const inputClass =
  "block h-9 w-full rounded-md border border-line bg-panel px-3 text-[14px] text-ink placeholder:text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20 disabled:bg-canvas aria-[invalid=true]:border-danger";

/** Label + control + optional hint/error, wired with ids for screen readers. */
export function Field({
  label,
  hint,
  error,
  required,
  children,
}: {
  label: string;
  hint?: string | undefined;
  error?: string | null | undefined;
  required?: boolean;
  children: (ids: { id: string; describedBy: string | undefined; invalid: boolean }) => ReactNode;
}) {
  const id = useId();
  const t = useTranslations("common");
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-[13px] font-medium text-ink-2">
        {label}
        {required ? (
          <span className="ml-1 text-danger">*</span>
        ) : (
          <span className="ml-1 text-[12px] font-normal text-muted">{t("optional")}</span>
        )}
      </label>
      {children({ id, describedBy, invalid: Boolean(error) })}
      {hint && (
        <p id={hintId} className="text-[12px] text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="text-[12px] text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`${inputClass} ${props.className ?? ""}`} />;
}
export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`${inputClass} ${props.className ?? ""}`} />;
}
export function TextArea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      className={`block w-full rounded-md border border-line bg-panel px-3 py-2 text-[14px] focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20 ${props.className ?? ""}`}
    />
  );
}

type Tone = "neutral" | "ok" | "warn" | "danger" | "info" | "accent";
const TONES: Record<Tone, string> = {
  neutral: "bg-line-soft text-ink-2",
  ok: "bg-ok-soft text-ok",
  warn: "bg-warn-soft text-warn",
  danger: "bg-danger-soft text-danger",
  info: "bg-info-soft text-info",
  accent: "bg-accent-soft text-accent",
};
export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center rounded px-1.5 py-0.5 text-[12px] font-medium whitespace-nowrap ${TONES[tone]}`}
    >
      {children}
    </span>
  );
}

const STATUS_TONES: Record<string, Tone> = {
  active: "ok",
  trial: "info",
  past_due: "warn",
  suspended: "warn",
  closed: "neutral",
  cancelled: "neutral",
  expired: "neutral",
  pending: "info",
  accepted: "ok",
  revoked: "neutral",
  disabled: "danger",
  success: "ok",
  denied: "danger",
  failure: "warn",
  none: "neutral",
};
/** Status label with a consistent colour across the console. */
export function StatusBadge({ status }: { status: string | null }) {
  const t = useTranslations("status");
  const key = status ?? "none";
  return <Badge tone={STATUS_TONES[key] ?? "neutral"}>{t.has(key) ? t(key) : key}</Badge>;
}

export function Banner({
  tone = "danger",
  children,
}: {
  tone?: "danger" | "ok" | "info" | "warn";
  children: ReactNode;
}) {
  const tones = {
    danger: "border-danger/30 bg-danger-soft text-danger",
    ok: "border-ok/30 bg-ok-soft text-ok",
    info: "border-info/30 bg-info-soft text-info",
    warn: "border-warn/30 bg-warn-soft text-warn",
  };
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={`rounded-md border px-3 py-2 text-[13px] ${tones[tone]}`}
    >
      {children}
    </div>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <div role="status" className="flex items-center gap-2 py-8 text-muted">
      <span
        className="size-4 animate-spin rounded-full border-2 border-line border-t-accent"
        aria-hidden
      />
      <span>{label}</span>
    </div>
  );
}

export function Panel({
  title,
  description,
  actions,
  children,
  className = "",
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-lg border border-line bg-panel ${className}`}>
      {(title ?? actions) && (
        <header className="flex flex-wrap items-start justify-between gap-2 border-b border-line-soft px-4 py-3">
          <div>
            {title && <h2 className="text-[15px] font-semibold text-ink">{title}</h2>}
            {description && <p className="mt-0.5 text-[12px] text-muted">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-[20px] font-semibold text-ink">{title}</h1>
        {subtitle && <div className="mt-0.5 text-[13px] text-muted">{subtitle}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-md border border-dashed border-line px-4 py-10 text-center">
      <p className="font-medium text-ink-2">{title}</p>
      {children && <div className="mt-2 text-[13px] text-muted">{children}</div>}
    </div>
  );
}

/** Table wrapper: horizontal scroll on small screens, consistent header style. */
export function DataTable({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="relative overflow-x-auto rounded-md border border-line">
      <table
        aria-label={label}
        className="w-full min-w-[640px] border-collapse text-left text-[13px]"
      >
        {children}
      </table>
    </div>
  );
}
export const th = "border-b border-line bg-canvas px-3 py-2 text-[12px] font-semibold text-muted";
export const td = "border-b border-line-soft px-3 py-2 align-top text-ink";

export function Pagination({
  page,
  pageSize,
  total,
  hasMore,
  onPage,
}: {
  page: number;
  pageSize: number;
  total?: number | undefined;
  hasMore?: boolean | undefined;
  onPage: (page: number) => void;
}) {
  const t = useTranslations("common");
  const pages = total === undefined ? undefined : Math.max(1, Math.ceil(total / pageSize));
  const canNext = pages === undefined ? Boolean(hasMore) : page < pages;
  return (
    <nav
      aria-label={t("pagination")}
      className="mt-3 flex items-center justify-between gap-2 text-[13px] text-muted"
    >
      <span>
        {total === undefined
          ? t("pageOnly", { page })
          : t("pageOf", { page, pages: pages ?? 1, total })}
      </span>
      <div className="flex gap-2">
        <Button size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          {t("previous")}
        </Button>
        <Button size="sm" disabled={!canNext} onClick={() => onPage(page + 1)}>
          {t("next")}
        </Button>
      </div>
    </nav>
  );
}

/** Native modal dialog: focus is trapped and Esc closes it (browser behaviour), focus returns on close. */
export function Dialog({
  open,
  title,
  onClose,
  children,
  wide = false,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      className={`m-auto w-[calc(100%-2rem)] rounded-lg border border-line bg-panel p-0 text-ink shadow-xl ${wide ? "max-w-2xl" : "max-w-md"}`}
    >
      {open && (
        <div className="p-5">
          <h2 id={titleId} className="mb-3 text-[16px] font-semibold">
            {title}
          </h2>
          {children}
        </div>
      )}
    </dialog>
  );
}

/**
 * A one-time secret (activation or reset link). Held in React state only: never written to storage, analytics or
 * the console; it disappears when the operator leaves the page. Copy uses the Clipboard API.
 */
export function OneTimeSecret({
  label,
  value,
  expiresAt,
  note,
}: {
  label: string;
  value: string;
  expiresAt?: string | undefined;
  note?: string | undefined;
}) {
  const t = useTranslations("secret");
  // Remember WHICH value was copied: when a reissue swaps in a new link, the button must not keep saying
  // "Copied" while the clipboard still holds the old (now revoked) link.
  const [copiedValue, setCopiedValue] = useState<string | null>(null);
  const copied = copiedValue === value;
  const id = useId();
  return (
    <div
      className="space-y-2 rounded-md border border-warn/40 bg-warn-soft p-3"
      data-testid="one-time-secret"
    >
      <label htmlFor={id} className="block text-[13px] font-semibold text-warn">
        {label}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          readOnly
          value={value}
          onFocus={(e) => {
            e.currentTarget.select();
          }}
          className={`${inputClass} font-mono text-[12px]`}
        />
        <Button
          variant="primary"
          size="md"
          onClick={() => {
            void navigator.clipboard.writeText(value).then(() => {
              setCopiedValue(value);
            });
          }}
        >
          {copied ? t("copied") : t("copy")}
        </Button>
      </div>
      <p className="text-[12px] text-warn">
        {t("onceOnly")}
        {expiresAt ? ` ${t("expires", { at: expiresAt })}` : ""}
      </p>
      {note && <p className="text-[12px] text-ink-2">{note}</p>}
    </div>
  );
}

export function DefinitionList({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-[minmax(8rem,12rem)_1fr]">
      {items.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-[13px] text-muted">{k}</dt>
          <dd className="text-[14px] break-words text-ink">{v ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
