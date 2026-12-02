"use client";
/**
 * Owner accounts and invitations of one restaurant. Access changes are restaurant-scoped (the person's other
 * restaurants are untouched). One-time links (activation, password reset) are shown once, from component state.
 * Copy-link delivery is the approved PILOT workflow; email delivery waits for a FORRES decision (Q8).
 */
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import {
  Banner,
  Button,
  DataTable,
  EmptyState,
  Field,
  OneTimeSecret,
  Panel,
  Select,
  StatusBadge,
  TextInput,
  td,
  th,
} from "../../components/ui";
import { ApiError, platformApi } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { useSession } from "../../lib/session";
import type { IssuedInvitation, Owner, RestaurantDetail } from "../../lib/types";
import { ConfirmDialog } from "../ConfirmDialog";
import { field } from "../../lib/forms";

interface Secret {
  label: string;
  value: string;
  expiresAt: string;
}

export function Accounts({ r, reload }: { r: RestaurantDetail; reload: () => Promise<void> }) {
  const t = useTranslations("accounts");
  const tc = useTranslations("common");
  const locale = useLocale();
  const { can } = useSession();
  const [secret, setSecret] = useState<Secret | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [access, setAccess] = useState<{ owner: Owner; action: "disable" | "enable" } | null>(null);
  const [busy, setBusy] = useState(false);
  const branchName = (id: string) => r.branches.find((b) => b.id === id)?.name ?? id.slice(0, 8);

  // One row per person: an owner may own several branches of this restaurant.
  const people = [...new Map(r.owners.map((o) => [o.userId, o])).values()].map((o) => ({
    ...o,
    branches: r.owners.filter((x) => x.userId === o.userId).map((x) => branchName(x.locationId)),
    accessStatus: r.owners.some((x) => x.userId === o.userId && x.accessStatus === "disabled")
      ? ("disabled" as const)
      : ("active" as const),
  }));

  const fail = (err: unknown) => {
    setError(
      err instanceof ApiError && err.status === 429
        ? t("rateLimited")
        : err instanceof ApiError && err.code === "already_member"
          ? t("alreadyMember")
          : err instanceof ApiError && err.status === 403
            ? tc("notAllowed")
            : tc("actionFailed"),
    );
  };

  async function issueInvitation(locationId: string, email: string, displayName?: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await platformApi.send<IssuedInvitation>(
        "POST",
        `/restaurants/${r.id}/invitations`,
        {
          locationId,
          email,
          ...(displayName ? { displayName } : {}),
        },
      );
      if (res.activationUrl)
        setSecret({
          label: t("activationLinkFor", { email: res.email }),
          value: res.activationUrl,
          expiresAt: res.expiresAt,
        });
      await reload();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function resetLink(owner: Owner) {
    setBusy(true);
    setError(null);
    try {
      const res = await platformApi.send<{ resetUrl: string; expiresAt: string }>(
        "POST",
        `/users/${owner.userId}/password-reset-link`,
      );
      setSecret({
        label: t("resetLinkFor", { email: owner.email }),
        value: res.resetUrl,
        expiresAt: res.expiresAt,
      });
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setBusy(true);
    setError(null);
    try {
      await platformApi.send("DELETE", `/invitations/${id}`);
      await reload();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {error && <Banner>{error}</Banner>}
      {secret && (
        <OneTimeSecret
          label={secret.label}
          value={secret.value}
          expiresAt={formatDateTime(secret.expiresAt, locale)}
          note={t("pilotDelivery")}
        />
      )}
      <Panel title={t("owners")} description={t("ownersExplain")}>
        {people.length === 0 ? (
          <EmptyState title={t("noOwners")} />
        ) : (
          <DataTable label={t("owners")}>
            <thead>
              <tr>
                <th className={th}>{t("name")}</th>
                <th className={th}>{t("email")}</th>
                <th className={th}>{t("branches")}</th>
                <th className={th}>{t("access")}</th>
                <th className={th}>
                  <span className="sr-only">{t("actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {people.map((o) => (
                <tr key={o.userId}>
                  <td className={td}>{o.displayName}</td>
                  <td className={`${td} break-all`}>{o.email}</td>
                  <td className={td}>{o.branches.join("、")}</td>
                  <td className={td}>
                    <StatusBadge status={o.accessStatus} />
                    {o.accessStatus === "disabled" && o.disabledReason && (
                      <span className="block text-[12px] text-muted">{o.disabledReason}</span>
                    )}
                  </td>
                  <td className={`${td} whitespace-nowrap text-right`}>
                    {can("accounts.manage") && (
                      <div className="flex justify-end gap-2">
                        {o.accessStatus === "active" && (
                          <Button size="sm" disabled={busy} onClick={() => void resetLink(o)}>
                            {t("issueReset")}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant={o.accessStatus === "active" ? "danger" : "primary"}
                          onClick={() => {
                            setAccess({
                              owner: o,
                              action: o.accessStatus === "active" ? "disable" : "enable",
                            });
                          }}
                        >
                          {o.accessStatus === "active" ? t("disable") : t("enable")}
                        </Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Panel>

      <Panel title={t("invitations")}>
        {r.invitations.length === 0 ? (
          <EmptyState title={t("noInvitations")} />
        ) : (
          <DataTable label={t("invitations")}>
            <thead>
              <tr>
                <th className={th}>{t("email")}</th>
                <th className={th}>{t("branch")}</th>
                <th className={th}>{t("status")}</th>
                <th className={th}>{t("expires")}</th>
                <th className={th}>{t("issued")}</th>
                <th className={th}>
                  <span className="sr-only">{t("actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {r.invitations.map((i) => (
                <tr key={i.id}>
                  <td className={`${td} break-all`}>{i.email}</td>
                  <td className={td}>{branchName(i.locationId)}</td>
                  <td className={td}>
                    <StatusBadge status={i.status} />
                  </td>
                  <td className={`${td} whitespace-nowrap`}>
                    {formatDateTime(i.expiresAt, locale)}
                  </td>
                  <td className={`${td} whitespace-nowrap`}>
                    {formatDateTime(i.createdAt, locale)}
                  </td>
                  <td className={`${td} whitespace-nowrap text-right`}>
                    {can("accounts.invite") && i.status === "pending" && (
                      <Button size="sm" disabled={busy} onClick={() => void revoke(i.id)}>
                        {t("revoke")}
                      </Button>
                    )}
                    {can("accounts.invite") &&
                      (i.status === "expired" || i.status === "revoked") &&
                      r.status === "active" &&
                      !r.owners.some(
                        (o) =>
                          o.email.toLowerCase() === i.email.toLowerCase() &&
                          o.locationId === i.locationId,
                      ) && (
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => void issueInvitation(i.locationId, i.email)}
                        >
                          {t("reissue")}
                        </Button>
                      )}
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Panel>

      {can("accounts.invite") && r.status === "active" && (
        <Panel title={t("newInvitation")} description={t("newInvitationExplain")}>
          <form
            className="grid gap-3 sm:grid-cols-[12rem_1fr_1fr_auto] sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              const d = new FormData(e.currentTarget);
              const form = e.currentTarget;
              void issueInvitation(
                field(d, "locationId"),
                field(d, "email").trim(),
                field(d, "displayName").trim() || undefined,
              ).then(() => {
                form.reset();
              });
            }}
          >
            <Field label={t("branch")} required>
              {({ id }) => (
                <Select id={id} name="locationId" required>
                  {r.branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t("email")} required>
              {({ id }) => <TextInput id={id} name="email" type="email" maxLength={254} required />}
            </Field>
            <Field label={t("name")}>
              {({ id }) => <TextInput id={id} name="displayName" maxLength={80} />}
            </Field>
            <Button type="submit" variant="primary" disabled={busy}>
              {t("invite")}
            </Button>
          </form>
        </Panel>
      )}

      <ConfirmDialog
        open={access !== null}
        title={
          access?.action === "enable"
            ? t("enableTitle", { email: access.owner.email })
            : t("disableTitle", { email: access?.owner.email ?? "" })
        }
        description={access?.action === "enable" ? t("enableExplain") : t("disableExplain")}
        confirmLabel={access?.action === "enable" ? t("enable") : t("disable")}
        danger={access?.action === "disable"}
        onClose={() => {
          setAccess(null);
        }}
        onConfirm={async ({ reason }) => {
          if (!access) return;
          await platformApi.send(
            "POST",
            `/restaurants/${r.id}/accounts/${access.owner.userId}/${access.action}`,
            {
              reason,
            },
          );
          await reload();
        }}
      />
    </div>
  );
}
