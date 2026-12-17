"use client";
/**
 * キャッシュドロアを開ける: a deliberate, authorized opening from THIS register (no sale, change, refund, test, or
 * recovery of an opening whose outcome was unknown). The server checks the permission, the terminal, the reason and a
 * rate limit, and audits it; this component only executes what the server created.
 */
import type {
  CurrentTerminalResponse,
  DrawerOperationDto,
  DrawerReason,
} from "@restaurant-platform/contracts";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Banner, Button, Dialog } from "../../components/ui";
import { errorKey, staffApi } from "../../lib/api";
import { hardwareErrorKey, troubleKey, useHardwareEnv } from "./browser";
import { executeDrawer } from "./flows";

export function DrawerControl({
  terminal,
  recoveryOf,
  label,
  initialReason = "manual",
  className = "h-11 px-4",
  onDone,
}: {
  terminal: CurrentTerminalResponse;
  /** Opens as recovery of this failed / unknown operation. */
  recoveryOf?: DrawerOperationDto | null;
  label?: string;
  /** The reason preselected in the dialog (Settings' test button: "test"). */
  initialReason?: Exclude<DrawerReason, "sale">;
  className?: string;
  onDone?: () => void;
}) {
  const t = useTranslations();
  const env = useHardwareEnv();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<Exclude<DrawerReason, "sale">>(
    recoveryOf ? "recovery" : initialReason,
  );
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "info" | "error"; text: string } | null>(null);
  if (!terminal.permissions.canOpenDrawer || terminal.terminal.drawerConnection === "none")
    return null;

  const reasons: Exclude<DrawerReason, "sale">[] = recoveryOf
    ? ["recovery"]
    : ["manual", ...(terminal.terminal.refundDrawer ? (["refund"] as const) : []), "test"];

  async function submit() {
    setBusy(true);
    setMsg(null);
    try {
      const op = await staffApi.send<DrawerOperationDto>("POST", "/terminals/current/drawer/open", {
        reason,
        note: note.trim() || null,
        recoveryOf: reason === "recovery" ? (recoveryOf?.id ?? null) : null,
      });
      setMsg({ tone: "info", text: t("hardware.openSent") });
      const r = await executeDrawer(env, op, terminal.printer, window.location.pathname);
      setMsg({
        tone:
          r.state === "failed" || r.state === "unknown"
            ? "error"
            : r.state === "confirmed"
              ? "ok"
              : "info",
        text: `${t(`hardware.drawerStates.${r.state}`)}${r.state === "failed" || r.state === "unknown" ? ` ${t(troubleKey(r.error))}` : ""}`,
      });
      onDone?.();
    } catch (err) {
      setMsg({ tone: "error", text: t(hardwareErrorKey(err) ?? errorKey(err)) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button className={className} onClick={() => setOpen(true)}>
        {label ?? t("hardware.openDrawer")}
      </Button>
      {open && (
        <Dialog title={t("hardware.openDrawerTitle")} onClose={() => !busy && setOpen(false)}>
          <div className="space-y-3">
            {recoveryOf && <p className="text-[13px] text-ink-2">{t("hardware.recoverHelp")}</p>}
            <label className="block text-[14px] font-medium">
              {t("hardware.openReason")}
              <select
                value={reason}
                onChange={(e) => setReason(e.target.value as Exclude<DrawerReason, "sale">)}
                className="mt-1 h-11 w-full rounded-[10px] border border-line bg-white px-3"
              >
                {reasons.map((r) => (
                  <option key={r} value={r}>
                    {t(`hardware.reasons.${r}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-[14px] font-medium">
              {t("hardware.openNote")}
              <input
                value={note}
                maxLength={200}
                placeholder={t("hardware.openNotePlaceholder")}
                onChange={(e) => setNote(e.target.value)}
                className="mt-1 h-11 w-full rounded-[10px] border border-line bg-white px-3"
              />
            </label>
            {msg && <Banner tone={msg.tone}>{msg.text}</Banner>}
            <div className="grid grid-cols-2 gap-2 pt-1">
              <Button className="h-12" disabled={busy} onClick={() => setOpen(false)}>
                {t("common.close")}
              </Button>
              <Button variant="dark" className="h-12" disabled={busy} onClick={() => void submit()}>
                {t("hardware.openDrawer")}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
