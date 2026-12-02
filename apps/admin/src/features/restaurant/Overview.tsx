"use client";
/** Restaurant profile view + edit (PATCH with `version`: a concurrent change is reported, never overwritten). */
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import {
  Banner,
  Button,
  DefinitionList,
  Field,
  Panel,
  StatusBadge,
  TextArea,
  TextInput,
} from "../../components/ui";
import { ApiError, platformApi } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { useSession } from "../../lib/session";
import type { RestaurantDetail } from "../../lib/types";
import { field } from "../../lib/forms";

export function Overview({ r, reload }: { r: RestaurantDetail; reload: () => Promise<void> }) {
  const t = useTranslations("detail");
  const tw = useTranslations("wizard");
  const tc = useTranslations("common");
  const locale = useLocale();
  const { can } = useSession();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  async function save(form: HTMLFormElement) {
    const d = new FormData(form);
    const val = (k: string) => {
      const v = field(d, k).trim();
      return v === "" ? null : v;
    };
    setBusy(true);
    setError(null);
    try {
      await platformApi.send("PATCH", `/restaurants/${r.id}`, {
        version: r.version,
        name: field(d, "name").trim(),
        legalName: val("legalName"),
        contactName: val("contactName"),
        contactEmail: val("contactEmail"),
        contactPhone: val("contactPhone"),
        notes: val("notes"),
      });
      setEditing(false);
      setSaved(true);
      await reload();
    } catch (err) {
      if (err instanceof ApiError && err.code === "version_conflict") {
        setError(t("conflict"));
        await reload();
      } else if (err instanceof ApiError && err.code === "validation_failed")
        setError(tw("invalid"));
      else setError(tc("actionFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
      <Panel
        title={t("profile")}
        actions={
          can("restaurants.edit") &&
          !editing &&
          r.status !== "closed" && (
            <Button
              size="sm"
              onClick={() => {
                setEditing(true);
                setSaved(false);
              }}
            >
              {tc("edit")}
            </Button>
          )
        }
      >
        {saved && (
          <div className="mb-3">
            <Banner tone="ok">{t("saved")}</Banner>
          </div>
        )}
        {error && (
          <div className="mb-3">
            <Banner>{error}</Banner>
          </div>
        )}
        {editing ? (
          <form
            key={r.version}
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void save(e.currentTarget);
            }}
          >
            <Field label={tw("f.name")} required>
              {({ id }) => (
                <TextInput id={id} name="name" defaultValue={r.name} maxLength={120} required />
              )}
            </Field>
            <Field label={tw("f.legalName")}>
              {({ id }) => (
                <TextInput
                  id={id}
                  name="legalName"
                  defaultValue={r.legalName ?? ""}
                  maxLength={200}
                />
              )}
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={tw("f.contactName")}>
                {({ id }) => (
                  <TextInput
                    id={id}
                    name="contactName"
                    defaultValue={r.contact.name ?? ""}
                    maxLength={80}
                  />
                )}
              </Field>
              <Field label={tw("f.contactPhone")}>
                {({ id }) => (
                  <TextInput
                    id={id}
                    name="contactPhone"
                    defaultValue={r.contact.phone ?? ""}
                    pattern="[0-9+() \-]{6,30}"
                    inputMode="tel"
                  />
                )}
              </Field>
            </div>
            <Field label={tw("f.contactEmail")}>
              {({ id }) => (
                <TextInput
                  id={id}
                  name="contactEmail"
                  type="email"
                  defaultValue={r.contact.email ?? ""}
                  maxLength={254}
                />
              )}
            </Field>
            <Field label={tw("f.notes")} hint={tw("h.notes")}>
              {({ id, describedBy }) => (
                <TextArea
                  id={id}
                  name="notes"
                  rows={4}
                  defaultValue={r.notes ?? ""}
                  maxLength={2000}
                  aria-describedby={describedBy}
                />
              )}
            </Field>
            <div className="flex justify-end gap-2">
              <Button
                onClick={() => {
                  setEditing(false);
                  setError(null);
                }}
              >
                {tc("cancel")}
              </Button>
              <Button type="submit" variant="primary" disabled={busy}>
                {tc("save")}
              </Button>
            </div>
          </form>
        ) : (
          <DefinitionList
            items={[
              [tw("f.name"), r.name],
              [tw("f.legalName"), r.legalName ?? "—"],
              [tw("f.contactName"), r.contact.name ?? "—"],
              [tw("f.contactEmail"), r.contact.email ?? "—"],
              [tw("f.contactPhone"), r.contact.phone ?? "—"],
              [
                tw("f.notes"),
                r.notes ? <span className="whitespace-pre-wrap">{r.notes}</span> : "—",
              ],
            ]}
          />
        )}
      </Panel>
      <Panel title={t("summary")}>
        <DefinitionList
          items={[
            [t("status"), <StatusBadge key="s" status={r.status} />],
            [
              t("restaurantId"),
              <span key="id" className="font-mono text-[12px] break-all">
                {r.id}
              </span>,
            ],
            [t("created"), formatDateTime(r.createdAt, locale)],
            [t("branchCount"), String(r.branches.length)],
            ...(r.status === "suspended"
              ? ([
                  [t("suspendedAt"), formatDateTime(r.suspendedAt, locale)],
                  [t("suspendedReason"), r.suspendedReason ?? "—"],
                ] as [string, string][])
              : []),
          ]}
        />
      </Panel>
    </div>
  );
}
