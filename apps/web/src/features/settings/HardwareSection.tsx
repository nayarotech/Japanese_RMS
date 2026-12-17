"use client";
/**
 * ハードウェア設定 (hardware settings) for THIS device as a POS terminal: register it (or move a registered terminal
 * here after replacing a tablet), its receipt printer, 自動印刷 / 自動開放, the cash drawer connection and pin, refund
 * opening, 接続状態 and diagnostics (テスト印刷, test drawer, connection check), the USB / serial port, recent drawer
 * operations, and the branch's terminals. Owners edit (settings.manage); managers view. The API validates every
 * setting against the printer's real capabilities, so the choices here are only those the printer can do.
 */
import {
  type CurrentTerminalResponse,
  connectionCapabilities,
  type DrawerConnection,
  type DrawerPin,
  type PosTerminalCredentialDto,
  type PosTerminalDto,
  type PosTerminalsResponse,
  type PrinterDto,
  type PrintersResponse,
  printerCapabilities,
} from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, Banner, Button, ConfirmButton } from "../../components/ui";
import { errorKey, staffApi } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { adapterFor, type DeviceStatus, modelOfPrinter } from "../hardware/adapters";
import {
  hardwareErrorKey,
  troubleKey,
  useCurrentTerminal,
  useHardwareEnv,
} from "../hardware/browser";
import { DrawerControl } from "../hardware/DrawerControl";
import { connectionSupport, detectPlatform } from "../hardware/platform";
import {
  BAUD_RATES,
  choosePort,
  loadSavedPort,
  type SavedPort,
  SerialError,
  savePort,
  serialSupported,
} from "../hardware/serial";
import { forgetTerminal, saveTerminal } from "../hardware/terminal";
import { renderTestPage } from "../receipt/render";
import { useStaff } from "../staff/StaffProvider";
import { Field, INPUT, Section } from "./common";

type Msg = { tone: "ok" | "info" | "error"; text: string } | null;

interface Form {
  receiptPrinterId: string | null;
  autoPrint: boolean;
  autoDrawer: boolean;
  drawerConnection: DrawerConnection;
  drawerPin: DrawerPin;
  refundDrawer: boolean;
}

function formOf(t: PosTerminalDto): Form {
  return {
    receiptPrinterId: t.receiptPrinterId,
    autoPrint: t.autoPrint,
    autoDrawer: t.autoDrawer,
    drawerConnection: t.drawerConnection,
    drawerPin: t.drawerPin,
    refundDrawer: t.refundDrawer,
  };
}

export function HardwareSection({ canManage }: { canManage: boolean }) {
  const t = useTranslations("hardware");
  const { me } = useStaff();
  const locationId = me.location.id;
  const { current, loading, reload } = useCurrentTerminal();
  const [terminals, setTerminals] = useState<PosTerminalDto[] | null>(null);
  const [printers, setPrinters] = useState<PrinterDto[] | null>(null);
  const [msg, setMsg] = useState<Msg>(null);

  const loadLists = useCallback(async () => {
    const [ts, ps] = await Promise.all([
      staffApi.get<PosTerminalsResponse>("/terminals").catch(() => null),
      staffApi.get<PrintersResponse>("/printers").catch(() => null),
    ]);
    setTerminals(ts?.terminals ?? []);
    setPrinters(ps?.printers ?? []);
  }, []);
  useEffect(() => {
    void loadLists();
  }, [loadLists]);

  const refresh = useCallback(async () => {
    await Promise.all([reload(), loadLists()]);
  }, [reload, loadLists]);

  function adopt(c: PosTerminalCredentialDto) {
    saveTerminal(locationId, c);
    void refresh();
  }

  return (
    <Section id="hardware" title={t("title")} description={t("description")}>
      {!canManage && <Banner tone="info">{t("viewOnly")}</Banner>}
      {msg && <Banner tone={msg.tone}>{msg.text}</Banner>}
      {loading ? null : current ? (
        <ThisTerminal
          current={current}
          printers={printers ?? []}
          canManage={canManage}
          onChanged={refresh}
          onForget={() => {
            forgetTerminal(locationId);
            setMsg(null);
            void refresh();
          }}
          setMsg={setMsg}
        />
      ) : (
        <Register
          canManage={canManage}
          terminals={terminals ?? []}
          onRegistered={adopt}
          setMsg={setMsg}
        />
      )}
      <TerminalList
        terminals={terminals ?? []}
        currentId={current?.terminal.id ?? null}
        canManage={canManage}
        onRevoked={refresh}
        setMsg={setMsg}
      />
    </Section>
  );
}

function Register({
  canManage,
  terminals,
  onRegistered,
  setMsg,
}: {
  canManage: boolean;
  terminals: PosTerminalDto[];
  onRegistered: (c: PosTerminalCredentialDto) => void;
  setMsg: (m: Msg) => void;
}) {
  const t = useTranslations("hardware");
  const tc = useTranslations();
  const [name, setName] = useState("");
  const [moveId, setMoveId] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<PosTerminalCredentialDto>) {
    setBusy(true);
    setMsg(null);
    try {
      onRegistered(await fn());
    } catch (err) {
      setMsg({ tone: "error", text: tc(hardwareErrorKey(err) ?? errorKey(err)) });
    } finally {
      setBusy(false);
    }
  }

  if (!canManage) return <Banner tone="info">{t("notRegisteredStaff")}</Banner>;
  const moving = terminals.find((x) => x.id === moveId);
  return (
    <div className="space-y-4">
      <p className="text-[14px] text-ink-2">{t("notRegistered")}</p>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim())
            void run(() =>
              staffApi.send<PosTerminalCredentialDto>("POST", "/terminals", { name: name.trim() }),
            );
        }}
      >
        <div className="min-w-48 flex-1">
          <Field label={t("registerName")}>
            <input
              className={INPUT}
              value={name}
              maxLength={40}
              required
              placeholder={t("registerNamePlaceholder")}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
        </div>
        <Button type="submit" variant="dark" className="h-11 px-4" disabled={busy || !name.trim()}>
          {t("register")}
        </Button>
      </form>
      {terminals.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-48 flex-1">
              <Field label={t("moveHere")} hint={t("moveHereHelp")}>
                <select
                  className={INPUT}
                  value={moveId}
                  onChange={(e) => setMoveId(e.target.value)}
                >
                  <option value="">—</option>
                  {terminals.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            {moving && (
              <ConfirmButton
                className="h-11 px-4"
                label={t("move")}
                message={t("moveConfirm", { name: moving.name })}
                confirmLabel={t("move")}
                cancelLabel={tc("common.cancel")}
                onConfirm={() =>
                  void run(() =>
                    staffApi.send<PosTerminalCredentialDto>("POST", `/terminals/${moving.id}/pair`),
                  )
                }
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ThisTerminal({
  current,
  printers,
  canManage,
  onChanged,
  onForget,
  setMsg,
}: {
  current: CurrentTerminalResponse;
  printers: PrinterDto[];
  canManage: boolean;
  onChanged: () => Promise<void>;
  onForget: () => void;
  setMsg: (m: Msg) => void;
}) {
  const t = useTranslations("hardware");
  const tc = useTranslations();
  const locale = useLocale();
  const env = useHardwareEnv();
  const term = current.terminal;
  const [form, setForm] = useState<Form>(() => formOf(term));
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<DeviceStatus | null>(null);
  const [port, setPort] = useState<SavedPort | null>(null);
  const [baud, setBaud] = useState<number>(9600);
  useEffect(() => {
    setForm(formOf(term));
  }, [term]);
  useEffect(() => {
    const p = loadSavedPort();
    setPort(p);
    if (p) setBaud(p.baudRate);
  }, []);

  const defaultPrinter = printers.find((p) => p.isDefault) ?? null;
  const printer = form.receiptPrinterId
    ? (printers.find((p) => p.id === form.receiptPrinterId) ?? null)
    : defaultPrinter;
  const connection = printer ? modelOfPrinter(printer)?.connection : undefined;
  const caps = printer ? printerCapabilities(printer.model) : connectionCapabilities("browser");
  const adapter = useMemo(() => adapterFor(env, printer), [env, printer]);
  const isSerial = adapter.channel === "serial";
  const dirty = JSON.stringify(form) !== JSON.stringify(formOf(term));
  // This register IS this device: a connection its browser cannot drive cannot be chosen.
  const platform = useMemo(() => detectPlatform(), []);
  const supportOf = (p: PrinterDto | null) =>
    connectionSupport(p ? modelOfPrinter(p)?.connection : undefined, platform);
  const support = supportOf(printer);
  const drawerInvalid =
    form.drawerConnection === "printer" && (!caps.drawer || !caps.pins.includes(form.drawerPin));
  const invalid = !support.ok || drawerInvalid;
  const editable = canManage && !busy;

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      await staffApi.send("PUT", `/terminals/${term.id}`, {
        name: term.name,
        ...form,
        version: term.version,
      });
      setMsg({ tone: "ok", text: t("saved") });
      await onChanged();
    } catch (err) {
      setMsg({ tone: "error", text: tc(hardwareErrorKey(err) ?? errorKey(err)) });
    } finally {
      setBusy(false);
    }
  }

  async function testPrint() {
    if (!printer) return;
    setBusy(true);
    setMsg({ tone: "info", text: tc("printers.testSending") });
    try {
      const job = await renderTestPage((k, v) => tc(k, v), printer.name, printer.paperMm);
      const r = await adapter.printReceipt({
        job,
        kind: "test",
        callback: { path: window.location.pathname },
      });
      setMsg(resultMsg(r.state, r.error, "receiptStates"));
    } catch {
      setMsg({ tone: "error", text: tc("printers.renderFailed") });
    } finally {
      setBusy(false);
    }
  }

  async function checkConnection() {
    setBusy(true);
    setMsg(null);
    try {
      const [r, s] = await Promise.all([adapter.testConnection(), adapter.getDeviceStatus()]);
      setStatus(s);
      setMsg(
        r.state === "confirmed"
          ? { tone: "ok", text: t("statusOnline") }
          : r.error === "use_test_print"
            ? { tone: "info", text: t("capTap") }
            : { tone: "error", text: `${t("statusUnknown")} ${tc(troubleKey(r.error))}` },
      );
    } finally {
      setBusy(false);
    }
  }

  async function pickPort() {
    try {
      setPort(await choosePort(baud));
      setMsg(null);
    } catch (err) {
      setMsg({
        tone: "error",
        text: tc(troubleKey(err instanceof SerialError ? `serial_${err.code}` : null)),
      });
    }
  }

  function resultMsg(
    state: string,
    error: string | null,
    group: "receiptStates" | "drawerStates",
  ): Msg {
    const bad = state === "failed" || state === "unknown";
    return {
      tone: bad ? "error" : state === "confirmed" ? "ok" : "info",
      text: `${t(`${group}.${state}`)}${bad ? ` ${tc(troubleKey(error))}` : ""}`,
    };
  }

  const statusText = !printer
    ? t("statusDialog")
    : adapter.channel === "cloud"
      ? printer.online
        ? t("statusOnline")
        : printer.lastSeenAt
          ? t("statusOffline", { time: formatDateTime(printer.lastSeenAt, locale) })
          : t("statusNever")
      : adapter.channel === "device_app" && connection
        ? t("statusApp", { app: tc(`printers.apps.${connection}`) })
        : isSerial
          ? port
            ? status?.reachable === "yes"
              ? t("statusSerialReady")
              : t("statusUnknown")
            : t("statusSerialNoPort")
          : t("statusDialog");

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="dark">{t("thisDevice")}</Badge>
        <span className="font-semibold">{t("registered", { name: term.name })}</span>
      </div>

      <fieldset className="space-y-4" disabled={!canManage}>
        <Field label={t("receiptPrinter")}>
          <select
            className={INPUT}
            value={form.receiptPrinterId ?? ""}
            onChange={(e) => setForm({ ...form, receiptPrinterId: e.target.value || null })}
          >
            <option value="">
              {defaultPrinter
                ? t("branchDefault", { name: defaultPrinter.name })
                : t("branchDefaultNone")}
            </option>
            {printers.map((p) => {
              const ok = supportOf(p).ok;
              return (
                <option key={p.id} value={p.id} disabled={!ok}>
                  {p.name}
                  {ok ? "" : ` (${t("platform.notOnThisDevice")})`}
                </option>
              );
            })}
          </select>
        </Field>
        {!printer && <Banner tone="info">{t("noPrinter")}</Banner>}
        {!support.ok && support.reason && (
          <Banner tone="error">{t(`platform.${support.reason}`)}</Banner>
        )}

        <Toggle
          label={t("autoPrint")}
          hint={t("autoPrintHelp")}
          checked={form.autoPrint}
          onChange={(v) => setForm({ ...form, autoPrint: v })}
        />

        <Field label={t("drawerConnection")}>
          <select
            className={INPUT}
            value={form.drawerConnection}
            onChange={(e) =>
              setForm({ ...form, drawerConnection: e.target.value as DrawerConnection })
            }
          >
            <option value="none">{t("drawerNone")}</option>
            <option value="printer" disabled={!caps.drawer}>
              {t("drawerPrinter")}
            </option>
          </select>
        </Field>
        {form.drawerConnection === "printer" && (
          <>
            <Field label={t("drawerPin")} hint={t("pinHelp")}>
              <select
                className={INPUT}
                value={form.drawerPin}
                onChange={(e) => setForm({ ...form, drawerPin: e.target.value as DrawerPin })}
              >
                {(["pin2", "pin5"] as const).map((p) => (
                  <option key={p} value={p} disabled={!caps.pins.includes(p)}>
                    {t(p)}
                  </option>
                ))}
              </select>
            </Field>
            <Toggle
              label={t("autoDrawer")}
              hint={t("autoDrawerHelp")}
              checked={form.autoDrawer}
              onChange={(v) => setForm({ ...form, autoDrawer: v })}
            />
            <Toggle
              label={t("refundDrawer")}
              hint={t("refundDrawerHelp")}
              checked={form.refundDrawer}
              onChange={(v) => setForm({ ...form, refundDrawer: v })}
            />
          </>
        )}
        {drawerInvalid && <Banner>{tc("hardware.errors.drawer_unsupported")}</Banner>}
      </fieldset>
      {canManage && (
        <Button
          variant="dark"
          className="h-11 px-5"
          disabled={!editable || !dirty || invalid}
          onClick={() => void save()}
        >
          {t("save")}
        </Button>
      )}

      <div className="space-y-2">
        <h3 className="text-[15px] font-bold">{t("capabilities")}</h3>
        <ul className="list-disc space-y-0.5 pl-5 text-[13px] text-ink-2">
          <li>{caps.drawer ? t("capDrawer") : t("capDrawerNo")}</li>
          <li>{caps.confirmsResult ? t("capConfirm") : t("capNoConfirm")}</li>
          <li>{caps.unattended ? t("capUnattended") : t("capTap")}</li>
        </ul>
      </div>

      {isSerial && (
        <div className="space-y-2">
          <h3 className="text-[15px] font-bold">{t("serial")}</h3>
          {!serialSupported() ? (
            <Banner tone="info">{t("serialUnsupported")}</Banner>
          ) : (
            <>
              <p className="text-[13px] text-muted">{t("serialHelp")}</p>
              <div className="flex flex-wrap items-end gap-2">
                <div className="w-40">
                  <Field label={t("baudRate")}>
                    <select
                      className={INPUT}
                      value={baud}
                      onChange={(e) => {
                        const b = Number(e.target.value);
                        setBaud(b);
                        if (port) {
                          const next = { ...port, baudRate: b };
                          savePort(next);
                          setPort(next);
                        }
                      }}
                    >
                      {BAUD_RATES.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>
                <Button className="h-11 px-4" onClick={() => void pickPort()}>
                  {t("serialChoose")}
                </Button>
              </div>
              <p className="text-[13px]">
                {port
                  ? t("serialChosen", {
                      port:
                        port.usbVendorId != null
                          ? `USB ${port.usbVendorId.toString(16).padStart(4, "0")}:${(port.usbProductId ?? 0).toString(16).padStart(4, "0")}`
                          : "COM",
                    })
                  : t("serialNone")}
              </p>
            </>
          )}
        </div>
      )}

      <div className="space-y-2">
        <h3 className="text-[15px] font-bold">{t("status")}</h3>
        <p className="text-[14px]" data-testid="hardware-status">
          {statusText}
          {status?.paper === "out" && ` · ${t("paperOut")}`}
          {status?.paper === "near_end" && ` · ${t("paperNearEnd")}`}
          {status?.coverOpen && ` · ${t("coverOpen")}`}
        </p>
        <h3 className="pt-2 text-[15px] font-bold">{t("diagnostics")}</h3>
        <div className="flex flex-wrap gap-2">
          <Button
            className="h-11 px-4"
            disabled={busy || !printer}
            onClick={() => void testPrint()}
          >
            {t("testPrint")}
          </Button>
          <Button
            className="h-11 px-4"
            disabled={busy || !printer}
            onClick={() => void checkConnection()}
          >
            {t("testConnection")}
          </Button>
          <DrawerControl
            terminal={current}
            label={t("testDrawer")}
            initialReason="test"
            onDone={() => void onChanged()}
          />
        </div>
      </div>

      <div className="space-y-2">
        <h3 className="text-[15px] font-bold">{t("recentDrawer")}</h3>
        {current.recentDrawerOperations.length === 0 ? (
          <p className="text-[13px] text-muted">{t("noRecent")}</p>
        ) : (
          <ul className="space-y-1 text-[13px] text-ink-2">
            {current.recentDrawerOperations.map((op) => (
              <li key={op.id}>
                {formatDateTime(op.createdAt, locale)} · {t(`reasons.${op.reason}`)} ·{" "}
                {t(`states.${op.state}`)}
                {op.error ? ` (${op.error})` : ""}
              </li>
            ))}
          </ul>
        )}
      </div>

      <ConfirmButton
        className="h-11 px-4"
        label={t("forget")}
        message={t("forgetConfirm")}
        confirmLabel={t("forget")}
        cancelLabel={tc("common.cancel")}
        onConfirm={onForget}
      />
    </div>
  );
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-3 text-[14px]">
      <input
        type="checkbox"
        role="switch"
        className="mt-0.5 size-5 accent-ink"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        <span className="font-medium">{label}</span>
        <span className="block text-[12px] text-muted">{hint}</span>
      </span>
    </label>
  );
}

function TerminalList({
  terminals,
  currentId,
  canManage,
  onRevoked,
  setMsg,
}: {
  terminals: PosTerminalDto[];
  currentId: string | null;
  canManage: boolean;
  onRevoked: () => Promise<void>;
  setMsg: (m: Msg) => void;
}) {
  const t = useTranslations("hardware");
  const tc = useTranslations();
  const locale = useLocale();
  if (terminals.length === 0) return null;
  return (
    <div className="space-y-2">
      <h3 className="text-[15px] font-bold">{t("terminals")}</h3>
      <p className="text-[12px] text-muted">{t("terminalsHelp")}</p>
      <ul className="divide-y divide-line-2 rounded-[12px] border border-line">
        {terminals.map((x) => (
          <li key={x.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-[14px]">
            <span className="font-semibold">{x.name}</span>
            {x.id === currentId && <Badge tone="dark">{t("thisOne")}</Badge>}
            <span className="flex-1 text-[12px] text-muted">
              {x.lastSeenAt
                ? t("lastSeen", { time: formatDateTime(x.lastSeenAt, locale) })
                : t("neverSeen")}
            </span>
            {canManage && (
              <ConfirmButton
                className="h-9 px-3 text-[13px]"
                label={t("revoke")}
                message={t("revokeConfirm", { name: x.name })}
                confirmLabel={t("revoke")}
                cancelLabel={tc("common.cancel")}
                onConfirm={() => {
                  void staffApi
                    .send("DELETE", `/terminals/${x.id}`)
                    .then(onRevoked)
                    .catch((err: unknown) => {
                      setMsg({ tone: "error", text: tc(errorKey(err)) });
                    });
                }}
              />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
