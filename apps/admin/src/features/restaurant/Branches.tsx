"use client";
/**
 * Branches, their subscriptions and effective features. Plan changes keep history (new row; the previous one is
 * ended by the server). Branch-subscription suspension affects THAT branch only. Sensitive actions trigger step-up.
 */
import { useLocale, useTranslations } from "next-intl";
import { useRef, useState } from "react";
import {
  Badge,
  Banner,
  Button,
  DataTable,
  DefinitionList,
  Dialog,
  Field,
  OneTimeSecret,
  Panel,
  Select,
  StatusBadge,
  TextInput,
  td,
  th,
} from "../../components/ui";
import { ApiError, newIdempotencyKey, platformApi } from "../../lib/api";
import { FEATURE_KEYS, formatDate, formatDateTime } from "../../lib/format";
import { useSession } from "../../lib/session";
import type { Branch, IssuedInvitation, RestaurantDetail } from "../../lib/types";
import { ConfirmDialog } from "../ConfirmDialog";
import { field } from "../../lib/forms";
import { DEFAULT_TIME_ZONE, TIME_ZONES, useTimeZoneLabel } from "../../lib/timezones";

const CURRENT = new Set(["trial", "active", "past_due", "suspended"]);

function PlanChangeDialog({
  branch,
  onClose,
  onDone,
}: {
  branch: Branch | null;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const t = useTranslations("branches");
  const tp = useTranslations("plans");
  const tw = useTranslations("wizard");
  const tc = useTranslations("common");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(form: HTMLFormElement) {
    if (!branch) return;
    const d = new FormData(form);
    const note = field(d, "note").trim();
    setBusy(true);
    setError(null);
    try {
      await platformApi.send("POST", `/branches/${branch.id}/subscription`, {
        planCode: field(d, "planCode"),
        status: field(d, "status"),
        ...(note ? { note } : {}),
      });
      await onDone();
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === "reauth_required"
          ? t("reauthNeeded")
          : tc("actionFailed"),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={branch !== null}
      title={t("changePlanTitle", { branch: branch?.name ?? "" })}
      onClose={onClose}
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(e.currentTarget);
        }}
      >
        <p className="text-[13px] text-muted">{t("changePlanExplain")}</p>
        {error && <Banner>{error}</Banner>}
        <Field label={tw("f.plan")} required>
          {({ id }) => (
            <Select id={id} name="planCode" defaultValue={branch?.currentPlan ?? "basic"}>
              <option value="basic">{tp("names.basic")}</option>
              <option value="standard">{tp("names.standard")}</option>
            </Select>
          )}
        </Field>
        <Field label={tw("f.status")} required>
          {({ id }) => (
            <Select id={id} name="status" defaultValue="active">
              <option value="active">{tw("statuses.active")}</option>
              <option value="trial">{tw("statuses.trial")}</option>
            </Select>
          )}
        </Field>
        <Field label={t("changeReason")}>
          {({ id }) => <TextInput id={id} name="note" maxLength={500} />}
        </Field>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{tc("cancel")}</Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {t("changePlan")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function AddBranch({ tenantId, onDone }: { tenantId: string; onDone: () => Promise<void> }) {
  const t = useTranslations("branches");
  const tw = useTranslations("wizard");
  const tp = useTranslations("plans");
  const tc = useTranslations("common");
  const tzLabel = useTimeZoneLabel();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<IssuedInvitation | null>(null);
  const attempt = useRef<{ key: string; body: string } | null>(null);

  async function submit(form: HTMLFormElement) {
    const d = new FormData(form);
    const s = (k: string) => field(d, k).trim();
    const ownerEmail = s("ownerEmail");
    const payload = {
      branch: {
        name: s("name"),
        ...(s("address") ? { address: s("address") } : {}),
        ...(s("phone") ? { phone: s("phone") } : {}),
        timeZone: s("timeZone") || DEFAULT_TIME_ZONE,
      },
      subscription: { planCode: s("planCode"), status: s("status") },
      ...(ownerEmail ? { owner: { email: ownerEmail } } : {}),
    };
    const body = JSON.stringify(payload);
    if (attempt.current?.body !== body) attempt.current = { key: newIdempotencyKey(), body };
    setBusy(true);
    setError(null);
    try {
      const res = await platformApi.send<{ invitation: IssuedInvitation | null }>(
        "POST",
        `/restaurants/${tenantId}/branches`,
        payload,
        { idempotencyKey: attempt.current.key },
      );
      setIssued(res.invitation?.activationUrl ? res.invitation : null);
      form.reset();
      attempt.current = null;
      setOpen(false);
      await onDone();
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 0
          ? t("networkRetry")
          : err instanceof ApiError && err.code === "tenant_inactive"
            ? t("inactive")
            : err instanceof ApiError && err.code === "already_member"
              ? t("alreadyMember")
              : err instanceof ApiError && err.code === "validation_failed"
                ? tw("invalid")
                : tc("actionFailed"),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      {issued?.activationUrl && (
        <OneTimeSecret
          label={tw("activationLink", { email: issued.email })}
          value={issued.activationUrl}
          expiresAt={formatDateTime(issued.expiresAt, locale)}
          note={tw("pilotDelivery")}
        />
      )}
      {!open ? (
        <Button
          variant="primary"
          onClick={() => {
            setOpen(true);
            setIssued(null);
          }}
        >
          {t("add")}
        </Button>
      ) : (
        <Panel title={t("add")}>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void submit(e.currentTarget);
            }}
          >
            {error && <Banner>{error}</Banner>}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={tw("f.branchName")} required>
                {({ id }) => <TextInput id={id} name="name" maxLength={120} required />}
              </Field>
              <Field label={tw("f.phone")}>
                {({ id }) => (
                  <TextInput id={id} name="phone" pattern="[0-9+() \-]{6,30}" inputMode="tel" />
                )}
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={tw("f.address")}>
                {({ id }) => <TextInput id={id} name="address" maxLength={300} />}
              </Field>
              <Field label={tw("f.timeZone")} required>
                {({ id }) => (
                  <Select id={id} name="timeZone" defaultValue={DEFAULT_TIME_ZONE}>
                    {TIME_ZONES.map((tz) => (
                      <option key={tz} value={tz}>
                        {tzLabel(tz)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={tw("f.plan")} required>
                {({ id }) => (
                  <Select id={id} name="planCode" defaultValue="basic">
                    <option value="basic">{tp("names.basic")}</option>
                    <option value="standard">{tp("names.standard")}</option>
                  </Select>
                )}
              </Field>
              <Field label={tw("f.status")} required>
                {({ id }) => (
                  <Select id={id} name="status" defaultValue="active">
                    <option value="active">{tw("statuses.active")}</option>
                    <option value="trial">{tw("statuses.trial")}</option>
                  </Select>
                )}
              </Field>
            </div>
            <Field label={t("ownerEmail")} hint={t("ownerEmailHint")}>
              {({ id, describedBy }) => (
                <TextInput
                  id={id}
                  name="ownerEmail"
                  type="email"
                  maxLength={254}
                  aria-describedby={describedBy}
                />
              )}
            </Field>
            <div className="flex justify-end gap-2">
              <Button
                onClick={() => {
                  setOpen(false);
                }}
              >
                {tc("cancel")}
              </Button>
              <Button type="submit" variant="primary" disabled={busy}>
                {t("create")}
              </Button>
            </div>
          </form>
        </Panel>
      )}
    </div>
  );
}

export function Branches({ r, reload }: { r: RestaurantDetail; reload: () => Promise<void> }) {
  const t = useTranslations("branches");
  const tp = useTranslations("plans");
  const tf = useTranslations("features");
  const tzLabel = useTimeZoneLabel();
  const locale = useLocale();
  const { can } = useSession();
  const [planFor, setPlanFor] = useState<Branch | null>(null);
  const [suspend, setSuspend] = useState<{
    branch: Branch;
    subscriptionId: string;
    action: "suspend" | "reactivate";
  } | null>(null);

  return (
    <div className="space-y-4">
      {r.branches.map((b) => {
        const current = b.subscriptions.find((s) => CURRENT.has(s.status));
        return (
          <Panel
            key={b.id}
            title={b.name}
            description={<span className="font-mono">{b.id}</span>}
            actions={
              can("subscriptions.manage") && (
                <>
                  <Button
                    size="sm"
                    onClick={() => {
                      setPlanFor(b);
                    }}
                  >
                    {t("changePlan")}
                  </Button>
                  {current && current.status !== "suspended" && (
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => {
                        setSuspend({ branch: b, subscriptionId: current.id, action: "suspend" });
                      }}
                    >
                      {t("suspendSubscription")}
                    </Button>
                  )}
                  {current?.status === "suspended" && (
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => {
                        setSuspend({ branch: b, subscriptionId: current.id, action: "reactivate" });
                      }}
                    >
                      {t("reactivateSubscription")}
                    </Button>
                  )}
                </>
              )
            }
          >
            <div className="grid gap-4 lg:grid-cols-2">
              <DefinitionList
                items={[
                  [t("plan"), b.currentPlan ? tp(`names.${b.currentPlan}`) : t("noPlan")],
                  [t("subscriptionStatus"), <StatusBadge key="s" status={b.subscriptionStatus} />],
                  [t("address"), b.address ?? "—"],
                  [t("phone"), b.phone ?? "—"],
                  [t("timeZone"), tzLabel(b.timeZone)],
                  ...(current?.status === "suspended"
                    ? ([[t("suspendedReason"), current.suspendedReason ?? "—"]] as [
                        string,
                        string,
                      ][])
                    : []),
                ]}
              />
              <div>
                <p className="mb-2 text-[13px] font-medium text-ink-2">{t("effectiveFeatures")}</p>
                <ul className="flex flex-wrap gap-1.5" aria-label={t("effectiveFeatures")}>
                  {FEATURE_KEYS.map((f) => {
                    const on = b.effectiveFeatures.includes(f);
                    return (
                      <li key={f}>
                        <Badge tone={on ? "ok" : "neutral"}>
                          <span aria-hidden>{on ? "✓ " : "– "}</span>
                          <span className={on ? "" : "line-through"}>{tf(f)}</span>
                          <span className="sr-only">{on ? t("enabled") : t("disabled")}</span>
                        </Badge>
                      </li>
                    );
                  })}
                </ul>
                {b.effectiveFeatures.length === 0 && (
                  <p className="mt-2 text-[12px] text-warn">{t("noFeatures")}</p>
                )}
              </div>
            </div>
            <details className="mt-4">
              <summary className="cursor-pointer text-[13px] text-accent">
                {t("history", { count: b.subscriptions.length })}
              </summary>
              <div className="mt-2">
                <DataTable label={t("historyLabel")}>
                  <thead>
                    <tr>
                      <th className={th}>{t("plan")}</th>
                      <th className={th}>{t("subscriptionStatus")}</th>
                      <th className={th}>{t("startsAt")}</th>
                      <th className={th}>{t("endsAt")}</th>
                      <th className={th}>{t("note")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {b.subscriptions.map((s) => (
                      <tr key={s.id}>
                        <td className={td}>{tp(`names.${s.planCode}`)}</td>
                        <td className={td}>
                          <StatusBadge status={s.status} />
                        </td>
                        <td className={td}>{formatDate(s.startsAt, locale)}</td>
                        <td className={td}>{formatDate(s.endsAt, locale)}</td>
                        <td className={td}>{s.note ?? s.suspendedReason ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </DataTable>
              </div>
            </details>
          </Panel>
        );
      })}
      {can("restaurants.create") && r.status === "active" && (
        <AddBranch tenantId={r.id} onDone={reload} />
      )}
      <PlanChangeDialog
        branch={planFor}
        onClose={() => {
          setPlanFor(null);
        }}
        onDone={reload}
      />
      <ConfirmDialog
        open={suspend !== null}
        title={
          suspend?.action === "reactivate"
            ? t("reactivateTitle", { branch: suspend.branch.name })
            : t("suspendTitle", { branch: suspend?.branch.name ?? "" })
        }
        description={
          suspend?.action === "reactivate" ? t("reactivateExplain") : t("suspendExplain")
        }
        confirmLabel={
          suspend?.action === "reactivate" ? t("reactivateSubscription") : t("suspendSubscription")
        }
        danger={suspend?.action === "suspend"}
        onClose={() => {
          setSuspend(null);
        }}
        onConfirm={async ({ reason }) => {
          if (!suspend) return;
          await platformApi.send(
            "POST",
            `/subscriptions/${suspend.subscriptionId}/${suspend.action}`,
            { reason },
          );
          await reload();
        }}
      />
    </div>
  );
}
