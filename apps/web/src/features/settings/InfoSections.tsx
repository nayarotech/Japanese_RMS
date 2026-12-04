"use client";
/** 店舗情報 (restaurant), 拠点情報 (branch), レシート設定 (receipt display) and その他 (preferences). */
import type { RestaurantSettingsResponse } from "@restaurant-platform/contracts";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState } from "react";
import { Banner } from "../../components/ui";
import { staffApi } from "../../lib/api";
import { type FormSubmitEvent, field } from "../../lib/forms";
import { Field, INPUT, ReadOnly, SaveBar, Section, TEXTAREA, useSave } from "./common";

type S = RestaurantSettingsResponse;
interface Props {
  s: S;
  reload: () => Promise<void>;
  onDirty: (section: string, dirty: boolean) => void;
}
/** Empty input = clear the optional value. */
const orNull = (v: string) => (v.trim() === "" ? null : v.trim());

export function RestaurantSection({ s, reload, onDirty }: Props) {
  const t = useTranslations("settings");
  const dirty = (d: boolean) => onDirty("restaurant", d);
  const { busy, save, banner } = useSave(reload, dirty);
  const editable = s.permissions.canManageRestaurant;
  const label = (group: string, value: string | null) =>
    value === null ? "—" : t.has(`${group}.${value}`) ? t(`${group}.${value}`) : value;
  function submit(e: FormSubmitEvent) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void save(() =>
      staffApi.send("PATCH", "/settings/restaurant", {
        version: s.restaurant.version,
        name: field(f, "name").trim(),
        legalName: orNull(field(f, "legalName")),
        contactName: orNull(field(f, "contactName")),
        contactEmail: orNull(field(f, "contactEmail")),
        contactPhone: orNull(field(f, "contactPhone")),
      }),
    );
  }
  return (
    <Section
      id="restaurant"
      title={t("restaurant.title")}
      description={t("restaurant.description")}
    >
      {banner}
      {s.permissions.canManage && !editable && (
        <Banner tone="info">{t("restaurant.restaurantWideOnly")}</Banner>
      )}
      <form
        key={s.restaurant.version}
        onSubmit={submit}
        onChange={() => dirty(true)}
        className="grid grid-cols-1 gap-4 sm:grid-cols-2"
      >
        <Field label={t("restaurant.name")} hint={t("restaurant.nameHint")}>
          <input
            name="name"
            required
            maxLength={120}
            disabled={!editable}
            defaultValue={s.restaurant.name}
            className={INPUT}
          />
        </Field>
        <Field label={t("restaurant.legalName")} optional>
          <input
            name="legalName"
            maxLength={200}
            disabled={!editable}
            defaultValue={s.restaurant.legalName ?? ""}
            className={INPUT}
          />
        </Field>
        <Field label={t("restaurant.contactName")} optional>
          <input
            name="contactName"
            maxLength={80}
            disabled={!editable}
            defaultValue={s.restaurant.contactName ?? ""}
            className={INPUT}
          />
        </Field>
        <Field label={t("restaurant.contactEmail")} optional>
          <input
            name="contactEmail"
            type="email"
            maxLength={254}
            disabled={!editable}
            defaultValue={s.restaurant.contactEmail ?? ""}
            className={INPUT}
          />
        </Field>
        <Field label={t("restaurant.contactPhone")} optional hint={t("phoneHint")}>
          <input
            name="contactPhone"
            type="tel"
            maxLength={30}
            pattern="[0-9+() \-]{6,30}"
            disabled={!editable}
            defaultValue={s.restaurant.contactPhone ?? ""}
            className={INPUT}
          />
        </Field>
        <ReadOnly
          label={t("restaurant.plan")}
          value={`${label("plans", s.subscription.planCode)} · ${label("subscriptionStatus", s.subscription.status)}`}
          note={t("managedByForres")}
        />
        {editable && (
          <div className="sm:col-span-2">
            <SaveBar busy={busy} />
          </div>
        )}
      </form>
    </Section>
  );
}

export function BranchSection({ s, reload, onDirty }: Props) {
  const t = useTranslations("settings");
  const dirty = (d: boolean) => onDirty("branch", d);
  const { busy, save, banner } = useSave(reload, dirty);
  const editable = s.permissions.canManage;
  function submit(e: FormSubmitEvent) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void save(() =>
      staffApi.send("PATCH", "/settings/branch", {
        version: s.branch.version,
        name: field(f, "name").trim(),
        address: orNull(field(f, "address")),
        phone: orNull(field(f, "phone")),
      }),
    );
  }
  return (
    <Section
      id="branch"
      title={t("branch.title")}
      description={t("branch.description", { name: s.branch.name })}
    >
      {banner}
      <form
        key={s.branch.version}
        onSubmit={submit}
        onChange={() => dirty(true)}
        className="grid grid-cols-1 gap-4 sm:grid-cols-2"
      >
        <Field label={t("branch.name")}>
          <input
            name="name"
            required
            maxLength={80}
            disabled={!editable}
            defaultValue={s.branch.name}
            className={INPUT}
          />
        </Field>
        <Field label={t("branch.phone")} optional hint={t("phoneHint")}>
          <input
            name="phone"
            type="tel"
            maxLength={30}
            pattern="[0-9+() \-]{6,30}"
            disabled={!editable}
            defaultValue={s.branch.phone ?? ""}
            className={INPUT}
          />
        </Field>
        <div className="sm:col-span-2">
          <Field label={t("branch.address")} optional>
            <input
              name="address"
              maxLength={300}
              disabled={!editable}
              defaultValue={s.branch.address ?? ""}
              className={INPUT}
            />
          </Field>
        </div>
        <ReadOnly
          label={t("branch.timeZone")}
          value={s.branch.timeZone}
          note={t("branch.timeZoneNote")}
        />
        {editable && (
          <div className="sm:col-span-2">
            <SaveBar busy={busy} />
          </div>
        )}
      </form>
    </Section>
  );
}

export function ReceiptSection({ s, reload, onDirty }: Props) {
  const t = useTranslations("settings");
  const dirty = (d: boolean) => onDirty("receipt", d);
  const { busy, save, banner } = useSave(reload, dirty);
  const editable = s.permissions.canManage;
  const fromServer = () => ({
    header: s.receipt.header ?? "",
    footer: s.receipt.footer ?? "",
    showRestaurantName: s.receipt.showRestaurantName,
    showAddress: s.receipt.showAddress,
    showPhone: s.receipt.showPhone,
  });
  const [preview, setPreview] = useState(fromServer);
  // After a save or a conflict reload, start again from the server's current values.
  const [loadedVersion, setLoadedVersion] = useState(s.receipt.version);
  if (loadedVersion !== s.receipt.version) {
    setLoadedVersion(s.receipt.version);
    setPreview(fromServer());
  }
  function submit(e: FormSubmitEvent) {
    e.preventDefault();
    void save(() =>
      staffApi.send("PATCH", "/settings/receipt", {
        version: s.receipt.version,
        header: orNull(preview.header),
        footer: orNull(preview.footer),
        showRestaurantName: preview.showRestaurantName,
        showAddress: preview.showAddress,
        showPhone: preview.showPhone,
      }),
    );
  }
  const set = <K extends keyof typeof preview>(k: K, v: (typeof preview)[K]) => {
    setPreview((p) => ({ ...p, [k]: v }));
    dirty(true);
  };
  return (
    <Section id="receipt" title={t("receipt.title")} description={t("receipt.description")}>
      {banner}
      <form
        key={s.receipt.version}
        onSubmit={submit}
        className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_280px]"
      >
        <div className="space-y-4">
          <Field label={t("receipt.header")} optional hint={t("receipt.lengthHint")}>
            <textarea
              rows={3}
              maxLength={500}
              disabled={!editable}
              value={preview.header}
              onChange={(e) => set("header", e.target.value)}
              className={TEXTAREA}
            />
          </Field>
          <Field label={t("receipt.footer")} optional hint={t("receipt.lengthHint")}>
            <textarea
              rows={3}
              maxLength={500}
              disabled={!editable}
              value={preview.footer}
              onChange={(e) => set("footer", e.target.value)}
              className={TEXTAREA}
            />
          </Field>
          <fieldset className="space-y-2">
            <legend className="text-[14px] font-medium">{t("receipt.print")}</legend>
            {(
              [
                [
                  "showRestaurantName",
                  t("receipt.showRestaurantName", { name: s.restaurant.name }),
                ],
                ["showAddress", t("receipt.showAddress")],
                ["showPhone", t("receipt.showPhone")],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="flex items-center gap-2 text-[14px]">
                <input
                  type="checkbox"
                  disabled={!editable}
                  checked={preview[k]}
                  onChange={(e) => set(k, e.target.checked)}
                  className="size-4"
                />
                {label}
              </label>
            ))}
            {(preview.showAddress && !s.branch.address) ||
            (preview.showPhone && !s.branch.phone) ? (
              <p className="text-[12px] text-muted">{t("receipt.missingBranchInfo")}</p>
            ) : null}
          </fieldset>
          <Banner tone="info">{t("receipt.futureOnly")}</Banner>
          {editable && <SaveBar busy={busy} />}
        </div>
        {/* Preview of the top and bottom of the next receipt (text only, rendered as plain text). */}
        <div
          aria-label={t("receipt.preview")}
          className="h-fit rounded-[8px] border border-dashed border-line bg-white p-4 font-mono text-[12px]"
          data-testid="receipt-preview"
        >
          <p className="mb-2 text-[11px] text-muted">{t("receipt.preview")}</p>
          {preview.showRestaurantName && <p className="text-center">{s.restaurant.name}</p>}
          <p className="text-center font-bold">{s.branch.name}</p>
          {preview.showAddress && s.branch.address && (
            <p className="text-center">{s.branch.address}</p>
          )}
          {preview.showPhone && s.branch.phone && (
            <p className="text-center">TEL {s.branch.phone}</p>
          )}
          {preview.header && (
            <p className="mt-1 text-center whitespace-pre-line">{preview.header}</p>
          )}
          <p className="my-2 text-center text-muted">…</p>
          {preview.footer && <p className="text-center whitespace-pre-line">{preview.footer}</p>}
        </div>
      </form>
    </Section>
  );
}

export function OtherSection({
  s,
  reload,
  onDirty,
  canStorefront,
}: Props & { canStorefront: boolean }) {
  const t = useTranslations("settings");
  const { busy, save, banner } = useSave(reload, (d) => onDirty("other", d));
  const editable = s.permissions.canManage;
  const qr = s.preferences;
  return (
    <Section id="other" title={t("other.title")} description={t("other.description")}>
      {banner}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-line p-4">
        <div className="min-w-0 flex-1 basis-60">
          <p className="text-[15px] font-semibold">{t("other.qrTitle")}</p>
          <p className="text-[13px] text-muted">
            {qr.qrOrderingEntitled ? t("other.qrHelp") : t("other.qrNotInPlan")}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={qr.qrOrderingEnabled}
          aria-label={t("other.qrTitle")}
          disabled={!editable || busy || (!qr.qrOrderingEnabled && !qr.qrOrderingEntitled)}
          onClick={() =>
            void save(() =>
              staffApi.send("PATCH", "/settings/branch", {
                version: qr.version,
                qrOrderingEnabled: !qr.qrOrderingEnabled,
              }),
            )
          }
          className={`h-10 w-28 rounded-full text-[13px] font-semibold disabled:opacity-50 ${qr.qrOrderingEnabled ? "bg-brand-tint text-brand" : "bg-chip text-muted"}`}
        >
          {qr.qrOrderingEnabled ? t("other.on") : t("other.off")}
        </button>
      </div>
      <form
        // Remount after a save so the field shows the reloaded value.
        key={qr.version}
        onSubmit={(e: FormSubmitEvent) => {
          e.preventDefault();
          const amount = Number(field(new FormData(e.currentTarget), "defaultOpeningFloatYen"));
          void save(() =>
            staffApi.send("PATCH", "/settings/branch", {
              version: qr.version,
              defaultOpeningFloatYen: amount,
            }),
          );
        }}
        onChange={() => onDirty("other", true)}
        className="flex flex-wrap items-end justify-between gap-3 rounded-[12px] border border-line p-4"
      >
        <div className="min-w-0 flex-1 basis-60">
          <Field label={t("other.floatTitle")} hint={t("other.floatHelp")}>
            <input
              name="defaultOpeningFloatYen"
              type="number"
              inputMode="numeric"
              min={0}
              max={10_000_000}
              step={1}
              required
              defaultValue={qr.defaultOpeningFloatYen}
              disabled={!editable || busy}
              className={`${INPUT} max-w-48 text-right tabular-nums`}
            />
          </Field>
        </div>
        {editable && <SaveBar busy={busy} />}
      </form>
      <ul className="space-y-1 text-[14px]">
        {canStorefront && (
          <li>
            <Link href="/admin/storefront" className="font-medium text-brand underline">
              {t("other.storefrontLink")}
            </Link>
          </li>
        )}
        <li className="text-[13px] text-muted">{t("other.onlineHoursNote")}</li>
      </ul>
    </Section>
  );
}
