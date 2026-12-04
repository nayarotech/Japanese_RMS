"use client";
/**
 * Create-restaurant wizard (POST /restaurants). One Idempotency-Key per payload: a retry after a network failure
 * reuses it (the server returns the same restaurant), editing the form creates a new one. The owner activation link
 * is shown once, from component state only.
 */
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import {
  Banner,
  Button,
  DefinitionList,
  Field,
  OneTimeSecret,
  PageHeader,
  Panel,
  Select,
  TextArea,
  TextInput,
} from "../../../../components/ui";
import { ApiError, newIdempotencyKey, platformApi } from "../../../../lib/api";
import { formatDateTime, jstStartOfDay } from "../../../../lib/format";
import { useSession } from "../../../../lib/session";
import type { Brand, IssuedInvitation } from "../../../../lib/types";
import { useApiGet } from "../../../../lib/useApi";
import type { FormSubmitEvent } from "../../../../lib/forms";
import { useLocale } from "next-intl";
import { TIME_ZONES, useTimeZoneLabel } from "../../../../lib/timezones";

interface Draft {
  brandId: string;
  name: string;
  legalName: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  notes: string;
  branchName: string;
  address: string;
  phone: string;
  timeZone: string;
  planCode: "basic" | "standard";
  status: "active" | "trial";
  startsAt: string;
  endsAt: string;
  note: string;
  ownerEmail: string;
  ownerName: string;
}
const EMPTY: Draft = {
  brandId: "",
  name: "",
  legalName: "",
  contactName: "",
  contactEmail: "",
  contactPhone: "",
  notes: "",
  branchName: "",
  address: "",
  phone: "",
  timeZone: "Asia/Tokyo",
  planCode: "basic",
  status: "active",
  startsAt: "",
  endsAt: "",
  note: "",
  ownerEmail: "",
  ownerName: "",
};
const STEPS = ["restaurant", "branch", "subscription", "owner", "review"] as const;

interface Created {
  tenantId: string;
  locationId: string;
  planCode: string;
  invitation: IssuedInvitation;
}

const opt = (v: string) => (v.trim() ? v.trim() : undefined);

function toPayload(d: Draft, brands: Brand[]) {
  return {
    ...(brands.length > 1 && d.brandId ? { brandId: d.brandId } : {}),
    restaurant: {
      name: d.name.trim(),
      ...(opt(d.legalName) ? { legalName: opt(d.legalName) } : {}),
      ...(opt(d.contactName) ? { contactName: opt(d.contactName) } : {}),
      ...(opt(d.contactEmail) ? { contactEmail: opt(d.contactEmail) } : {}),
      ...(opt(d.contactPhone) ? { contactPhone: opt(d.contactPhone) } : {}),
      ...(opt(d.notes) ? { notes: opt(d.notes) } : {}),
    },
    branch: {
      name: d.branchName.trim(),
      ...(opt(d.address) ? { address: opt(d.address) } : {}),
      ...(opt(d.phone) ? { phone: opt(d.phone) } : {}),
      timeZone: d.timeZone,
    },
    subscription: {
      planCode: d.planCode,
      status: d.status,
      ...(d.startsAt ? { startsAt: jstStartOfDay(d.startsAt) } : {}),
      ...(d.endsAt ? { endsAt: jstStartOfDay(d.endsAt) } : {}),
      ...(opt(d.note) ? { note: opt(d.note) } : {}),
    },
    owner: {
      email: d.ownerEmail.trim(),
      ...(opt(d.ownerName) ? { displayName: opt(d.ownerName) } : {}),
    },
  };
}

export default function NewRestaurantPage() {
  const t = useTranslations("wizard");
  const tc = useTranslations("common");
  const tp = useTranslations("plans");
  const tz_ = useTimeZoneLabel();
  const locale = useLocale();
  const { can } = useSession();
  const brands = useApiGet<{ brands: Brand[] }>("/brands");
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [step, setStep] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [networkFailed, setNetworkFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ result: Created; replayed: boolean } | null>(null);
  const attempt = useRef<{ key: string; body: string } | null>(null);

  if (!can("restaurants.create"))
    return (
      <>
        <PageHeader title={t("title")} />
        <Banner>{tc("notAllowed")}</Banner>
      </>
    );

  const brandList = brands.data?.brands ?? [];
  const set = (k: keyof Draft) => (e: { target: { value: string } }) => {
    setDraft({ ...draft, [k]: e.target.value });
  };

  const next = (e: FormSubmitEvent) => {
    e.preventDefault();
    if (!e.currentTarget.reportValidity()) return;
    if (step === 2 && draft.endsAt && draft.startsAt && draft.endsAt <= draft.startsAt) {
      setError(t("endAfterStart"));
      return;
    }
    setError(null);
    setStep(step + 1);
  };

  async function submit() {
    const payload = toPayload(draft, brandList);
    const body = JSON.stringify(payload);
    // Same payload => same key (safe retry). Any change => a new request with a new key.
    if (attempt.current?.body !== body) attempt.current = { key: newIdempotencyKey(), body };
    setBusy(true);
    setError(null);
    setNetworkFailed(false);
    try {
      const res = await platformApi.send<Created>("POST", "/restaurants", payload, {
        idempotencyKey: attempt.current.key,
      });
      setCreated({ result: res, replayed: res.invitation.activationUrl === null });
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.status === 0 || err.status === 502 || err.status === 503)
      ) {
        setNetworkFailed(true);
      } else if (err instanceof ApiError && err.code === "validation_failed") {
        setError(t("invalid"));
      } else if (err instanceof ApiError && err.code === "platform_brand_missing") {
        setError(t("brandMissing"));
      } else if (err instanceof ApiError && err.code === "idempotency_in_progress") {
        setNetworkFailed(true);
      } else setError(tc("actionFailed"));
    } finally {
      setBusy(false);
    }
  }

  if (created) {
    const { result, replayed } = created;
    return (
      <>
        <PageHeader title={t("doneTitle")} />
        <Panel title={draft.name}>
          <div className="space-y-4">
            <Banner tone="ok">{t("created", { plan: tp(`names.${result.planCode}`) })}</Banner>
            {result.invitation.activationUrl ? (
              <OneTimeSecret
                label={t("activationLink", { email: result.invitation.email })}
                value={result.invitation.activationUrl}
                expiresAt={formatDateTime(result.invitation.expiresAt, locale)}
                note={t("pilotDelivery")}
              />
            ) : (
              replayed && <Banner tone="warn">{t("replayed")}</Banner>
            )}
            <div className="flex flex-wrap gap-2">
              <Link
                href={`/restaurants/${result.tenantId}`}
                className="inline-flex h-9 items-center rounded-md bg-accent px-4 text-[14px] font-medium text-white"
              >
                {t("openRestaurant")}
              </Link>
              {replayed && (
                <Link
                  href={`/restaurants/${result.tenantId}?tab=accounts`}
                  className="inline-flex h-9 items-center rounded-md border border-line px-4 text-[14px]"
                >
                  {t("reissue")}
                </Link>
              )}
            </div>
          </div>
        </Panel>
      </>
    );
  }

  const current = STEPS[step] ?? "review";
  return (
    <>
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      <ol className="mb-4 flex flex-wrap gap-2 text-[12px]" aria-label={t("progress")}>
        {STEPS.map((s, i) => (
          <li
            key={s}
            aria-current={i === step ? "step" : undefined}
            className={`rounded-full border px-3 py-1 ${
              i === step
                ? "border-accent bg-accent text-white"
                : i < step
                  ? "border-accent/40 bg-accent-soft text-accent"
                  : "border-line bg-panel text-muted"
            }`}
          >
            {i + 1}. {t(`steps.${s}`)}
          </li>
        ))}
      </ol>
      {brands.data && brandList.length === 0 && <Banner>{t("brandMissing")}</Banner>}
      <div className="max-w-2xl">
        <Panel title={t(`steps.${current}`)}>
          {error && (
            <div className="mb-3">
              <Banner>{error}</Banner>
            </div>
          )}
          {current === "review" ? (
            <div className="space-y-4">
              <DefinitionList
                items={[
                  [t("f.name"), draft.name],
                  [t("f.legalName"), draft.legalName || "—"],
                  [t("f.contactName"), draft.contactName || "—"],
                  [t("f.contactEmail"), draft.contactEmail || "—"],
                  [t("f.contactPhone"), draft.contactPhone || "—"],
                  [t("f.branchName"), draft.branchName],
                  [t("f.address"), draft.address || "—"],
                  [t("f.timeZone"), tz_(draft.timeZone)],
                  [t("f.plan"), tp(`names.${draft.planCode}`)],
                  [t("f.status"), t(`statuses.${draft.status}`)],
                  [t("f.startsAt"), draft.startsAt || t("today")],
                  [t("f.endsAt"), draft.endsAt || t("noEnd")],
                  [t("f.ownerEmail"), draft.ownerEmail],
                  [t("f.ownerName"), draft.ownerName || "—"],
                ]}
              />
              <Banner tone="info">{t("reviewNote")}</Banner>
              {networkFailed && <Banner tone="warn">{t("networkRetry")}</Banner>}
              <div className="flex justify-between gap-2">
                <Button
                  onClick={() => {
                    setStep(step - 1);
                  }}
                  disabled={busy}
                >
                  {tc("back")}
                </Button>
                <Button
                  variant="primary"
                  disabled={busy || brandList.length === 0}
                  onClick={() => void submit()}
                >
                  {networkFailed ? t("retry") : t("create")}
                </Button>
              </div>
            </div>
          ) : (
            <form className="space-y-3" onSubmit={next} noValidate={false}>
              {current === "restaurant" && (
                <>
                  {brandList.length > 1 && (
                    <Field label={t("f.brand")} required>
                      {({ id }) => (
                        <Select id={id} value={draft.brandId} onChange={set("brandId")} required>
                          <option value="">{tc("choose")}</option>
                          {brandList.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.displayName}
                            </option>
                          ))}
                        </Select>
                      )}
                    </Field>
                  )}
                  <Field label={t("f.name")} hint={t("h.name")} required>
                    {({ id, describedBy }) => (
                      <TextInput
                        id={id}
                        value={draft.name}
                        onChange={set("name")}
                        maxLength={120}
                        aria-describedby={describedBy}
                        required
                      />
                    )}
                  </Field>
                  <Field label={t("f.legalName")}>
                    {({ id }) => (
                      <TextInput
                        id={id}
                        value={draft.legalName}
                        onChange={set("legalName")}
                        maxLength={200}
                      />
                    )}
                  </Field>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label={t("f.contactName")}>
                      {({ id }) => (
                        <TextInput
                          id={id}
                          value={draft.contactName}
                          onChange={set("contactName")}
                          maxLength={80}
                        />
                      )}
                    </Field>
                    <Field label={t("f.contactPhone")}>
                      {({ id }) => (
                        <TextInput
                          id={id}
                          value={draft.contactPhone}
                          onChange={set("contactPhone")}
                          pattern="[0-9+() \-]{6,30}"
                          inputMode="tel"
                        />
                      )}
                    </Field>
                  </div>
                  <Field label={t("f.contactEmail")}>
                    {({ id }) => (
                      <TextInput
                        id={id}
                        type="email"
                        value={draft.contactEmail}
                        onChange={set("contactEmail")}
                        maxLength={254}
                      />
                    )}
                  </Field>
                  <Field label={t("f.notes")} hint={t("h.notes")}>
                    {({ id, describedBy }) => (
                      <TextArea
                        id={id}
                        rows={3}
                        value={draft.notes}
                        onChange={set("notes")}
                        maxLength={2000}
                        aria-describedby={describedBy}
                      />
                    )}
                  </Field>
                </>
              )}
              {current === "branch" && (
                <>
                  <Field label={t("f.branchName")} hint={t("h.branchName")} required>
                    {({ id, describedBy }) => (
                      <TextInput
                        id={id}
                        value={draft.branchName}
                        onChange={set("branchName")}
                        maxLength={120}
                        aria-describedby={describedBy}
                        required
                      />
                    )}
                  </Field>
                  <Field label={t("f.address")}>
                    {({ id }) => (
                      <TextInput
                        id={id}
                        value={draft.address}
                        onChange={set("address")}
                        maxLength={300}
                      />
                    )}
                  </Field>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label={t("f.phone")}>
                      {({ id }) => (
                        <TextInput
                          id={id}
                          value={draft.phone}
                          onChange={set("phone")}
                          pattern="[0-9+() \-]{6,30}"
                          inputMode="tel"
                        />
                      )}
                    </Field>
                    <Field label={t("f.timeZone")} required>
                      {({ id }) => (
                        <Select id={id} value={draft.timeZone} onChange={set("timeZone")}>
                          {TIME_ZONES.map((tz) => (
                            <option key={tz} value={tz}>
                              {tz_(tz)}
                            </option>
                          ))}
                        </Select>
                      )}
                    </Field>
                  </div>
                </>
              )}
              {current === "subscription" && (
                <>
                  <fieldset className="space-y-2">
                    <legend className="text-[13px] font-medium text-ink-2">{t("f.plan")}</legend>
                    {(["basic", "standard"] as const).map((p) => (
                      <label
                        key={p}
                        className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 ${draft.planCode === p ? "border-accent bg-accent-soft" : "border-line"}`}
                      >
                        <input
                          type="radio"
                          name="plan"
                          value={p}
                          checked={draft.planCode === p}
                          onChange={() => {
                            setDraft({ ...draft, planCode: p });
                          }}
                          className="mt-1"
                        />
                        <span>
                          <span className="block font-medium">{tp(`names.${p}`)}</span>
                          <span className="block text-[12px] text-muted">{tp(`summary.${p}`)}</span>
                        </span>
                      </label>
                    ))}
                    <p className="text-[12px] text-muted">{t("noPremium")}</p>
                  </fieldset>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Field label={t("f.status")} required>
                      {({ id }) => (
                        <Select id={id} value={draft.status} onChange={set("status")}>
                          <option value="active">{t("statuses.active")}</option>
                          <option value="trial">{t("statuses.trial")}</option>
                        </Select>
                      )}
                    </Field>
                    <Field label={t("f.startsAt")} hint={t("h.startsAt")}>
                      {({ id, describedBy }) => (
                        <TextInput
                          id={id}
                          type="date"
                          value={draft.startsAt}
                          onChange={set("startsAt")}
                          aria-describedby={describedBy}
                        />
                      )}
                    </Field>
                    <Field label={t("f.endsAt")} hint={t("h.endsAt")}>
                      {({ id, describedBy }) => (
                        <TextInput
                          id={id}
                          type="date"
                          value={draft.endsAt}
                          onChange={set("endsAt")}
                          aria-describedby={describedBy}
                        />
                      )}
                    </Field>
                  </div>
                  <Field label={t("f.note")}>
                    {({ id }) => (
                      <TextInput
                        id={id}
                        value={draft.note}
                        onChange={set("note")}
                        maxLength={500}
                      />
                    )}
                  </Field>
                </>
              )}
              {current === "owner" && (
                <>
                  <Field label={t("f.ownerEmail")} hint={t("h.ownerEmail")} required>
                    {({ id, describedBy }) => (
                      <TextInput
                        id={id}
                        type="email"
                        value={draft.ownerEmail}
                        onChange={set("ownerEmail")}
                        maxLength={254}
                        aria-describedby={describedBy}
                        required
                      />
                    )}
                  </Field>
                  <Field label={t("f.ownerName")}>
                    {({ id }) => (
                      <TextInput
                        id={id}
                        value={draft.ownerName}
                        onChange={set("ownerName")}
                        maxLength={80}
                      />
                    )}
                  </Field>
                </>
              )}
              <div className="flex justify-between gap-2 pt-2">
                {step > 0 ? (
                  <Button
                    onClick={() => {
                      setStep(step - 1);
                    }}
                  >
                    {tc("back")}
                  </Button>
                ) : (
                  <Link
                    href="/restaurants"
                    className="inline-flex h-9 items-center rounded-md border border-line px-4 text-[14px]"
                  >
                    {tc("cancel")}
                  </Link>
                )}
                <Button type="submit" variant="primary">
                  {tc("next")}
                </Button>
              </div>
            </form>
          )}
        </Panel>
      </div>
    </>
  );
}
