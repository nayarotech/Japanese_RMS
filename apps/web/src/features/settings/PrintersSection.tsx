"use client";
/**
 * Settings → Printers: the branch's receipt printers, chosen as in AirREGI by maker → connection → MODEL. The model
 * decides how the printer is reached (LAN: Epson Server Direct Print / Star CloudPRNT, where the printer collects jobs
 * from our server; Bluetooth: the maker's print app on the tablet the printer is paired with; or the device's print
 * dialog), which paper widths it takes and which setup steps are shown.
 */
import {
  PRINTER_MODELS,
  type PrinterBrand,
  type PrinterConnection,
  type PrinterDto,
  type PrinterModel,
  type PrintersResponse,
  isCloudConnection,
} from "@restaurant-platform/contracts";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { Banner, Button, ConfirmButton, Dialog } from "../../components/ui";
import { ApiError, errorKey, staffApi } from "../../lib/api";
import { sendToCloudPrinter } from "../receipt/cloud";
import {
  type DeviceConnection,
  deviceLink,
  isDeviceConnection,
  openDeviceLink,
  readDeviceResult,
} from "../receipt/device";
import { troubleKey } from "../hardware/browser";
import { receiptBytes } from "../hardware/escpos";
import { SerialError, writeBytes } from "../hardware/serial";
import { renderTestPage } from "../receipt/render";
import { INPUT, Section } from "./common";

const BRANDS: PrinterBrand[] = ["epson", "star", "seiko", "citizen", "bixolon", "other"];

/** The maker apps a device connection prints through (free; App Store / Google Play). */
const APPS: Record<DeviceConnection, { ios: string | null; android: string }> = {
  star_passprnt: {
    ios: "https://apps.apple.com/app/id979827520",
    android: "https://play.google.com/store/search?q=Star%20PassPRNT&c=apps",
  },
  epson_tmassistant: {
    ios: "https://apps.apple.com/app/id1324935555",
    android: "https://play.google.com/store/apps/details?id=com.epson.tmassistant",
  },
  sii_agent: {
    ios: "https://apps.apple.com/app/id1502527506",
    android: "https://play.google.com/store/apps/details?id=com.seikoinstruments.siiurlprintagent",
  },
  rawbt: {
    ios: null,
    android: "https://play.google.com/store/apps/details?id=ru.a402d.rawbtprinter",
  },
};
export const modelOf = (code: string): PrinterModel | undefined =>
  PRINTER_MODELS.find((m) => m.code === code);

/** The URL a cloud printer polls (entered once in the printer's own setup page). */
export function printerUrl(p: PrinterDto): string | null {
  const m = modelOf(p.model);
  if (!m || !isCloudConnection(m.connection) || !p.deviceToken) return null;
  const kind = m.connection === "epson_sdp" ? "epson" : "star";
  return `${window.location.origin}/api/v1/cloudprint/${kind}/${p.deviceToken}`;
}

export function PrintersSection({ canManage }: { canManage: boolean }) {
  const t = useTranslations("printers");
  const tc = useTranslations();
  const [printers, setPrinters] = useState<PrinterDto[] | null>(null);
  const [editing, setEditing] = useState<PrinterDto | "new" | null>(null);
  const [setup, setSetup] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "info" | "error"; text: string } | null>(
    null,
  );
  const [testing, setTesting] = useState<string | null>(null);

  useEffect(() => {
    // Back from a maker's app after a test print.
    const back = readDeviceResult();
    if (back)
      setNotice(
        back.ok
          ? { tone: "ok", text: t("testPrinted") }
          : { tone: "error", text: t("testFailed", { reason: back.message ?? "" }) },
      );
    // Once on load.
  }, []);

  const load = useCallback(async () => {
    try {
      setPrinters((await staffApi.get<PrintersResponse>("/printers")).printers);
    } catch (err) {
      setNotice({ tone: "error", text: tc(errorKey(err)) });
    }
  }, [tc]);
  useEffect(() => {
    void load();
    // Online status follows the printers' polling.
    const id = setInterval(() => void load(), 15_000);
    return () => clearInterval(id);
  }, [load]);

  async function test(p: PrinterDto) {
    const conn = modelOf(p.model)?.connection;
    if (conn === "escpos_serial") {
      // USB / serial printer on this computer: the port chosen in Settings → Hardware (Chrome / Edge).
      setTesting(p.id);
      try {
        const job = await renderTestPage((k, v) => tc(k, v), p.name, p.paperMm);
        await writeBytes(receiptBytes(job));
        setNotice({ tone: "info", text: tc("hardware.receiptStates.sent") });
      } catch (err) {
        setNotice({
          tone: "error",
          text: tc(troubleKey(err instanceof SerialError ? `serial_${err.code}` : "render_failed")),
        });
      } finally {
        setTesting(null);
      }
      return;
    }
    if (isDeviceConnection(conn)) {
      try {
        const job = await renderTestPage((k, v) => tc(k, v), p.name, p.paperMm);
        setNotice({ tone: "info", text: t(`opening.${conn}`) });
        openDeviceLink(deviceLink(conn, job, p.paperMm));
      } catch {
        setNotice({ tone: "error", text: t("renderFailed") });
      }
      return;
    }
    setTesting(p.id);
    setNotice({ tone: "info", text: t("testSending") });
    try {
      const job = await renderTestPage((k, v) => tc(k, v), p.name, p.paperMm);
      const r = await sendToCloudPrinter(p.id, job, { kind: "test" });
      setNotice(
        r.outcome === "printed"
          ? { tone: "ok", text: t("testPrinted") }
          : r.outcome === "failed"
            ? { tone: "error", text: t("testFailed", { reason: r.error ?? "" }) }
            : { tone: "info", text: t("testWaiting") },
      );
    } catch (err) {
      setNotice({ tone: "error", text: tc(errorKey(err)) });
    } finally {
      setTesting(null);
      void load();
    }
  }

  async function remove(p: PrinterDto) {
    try {
      await staffApi.send("DELETE", `/printers/${p.id}`);
      await load();
    } catch (err) {
      setNotice({ tone: "error", text: tc(errorKey(err)) });
    }
  }

  const setupPrinter = printers?.find((p) => p.id === setup) ?? null;
  return (
    <Section id="printers" title={t("title")} description={t("description")}>
      {notice && <Banner tone={notice.tone}>{notice.text}</Banner>}
      {printers === null ? (
        <p className="text-[13px] text-muted">{tc("common.loading")}</p>
      ) : printers.length === 0 ? (
        <p className="rounded-[12px] border border-dashed border-line px-4 py-6 text-center text-[13px] text-muted">
          {t("none")}
        </p>
      ) : (
        <ul className="space-y-2">
          {printers.map((p) => {
            const m = modelOf(p.model);
            const cloud = isCloudConnection(m?.connection);
            const viaApp = isDeviceConnection(m?.connection);
            const serial = m?.connection === "escpos_serial";
            return (
              <li
                key={p.id}
                className="flex flex-wrap items-center gap-3 rounded-[12px] border border-line p-3"
              >
                <span
                  aria-hidden
                  className={`size-2.5 shrink-0 rounded-full ${!cloud ? "bg-line" : p.online ? "bg-green-500" : "bg-brand"}`}
                />
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] font-bold">
                    {p.name}
                    {p.isDefault && (
                      <span className="ml-2 rounded-full bg-ink px-2 py-0.5 text-[11px] font-semibold text-white">
                        {t("defaultBadge")}
                      </span>
                    )}
                  </p>
                  <p className="text-[12px] text-muted">
                    {m ? `${t(`brands.${m.brand}`)} ${m.name}` : p.model} · {p.paperMm}mm ·{" "}
                    {viaApp
                      ? t(`apps.${m.connection}`)
                      : serial
                        ? t("viaSerial")
                        : !cloud
                          ? t("viaDialog")
                          : p.online
                            ? t("online")
                            : p.lastSeenAt
                              ? t("offlineSince", { time: new Date(p.lastSeenAt).toLocaleString() })
                              : t("neverConnected")}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {((cloud && canManage) || viaApp) && (
                    <Button className="h-9 px-3 text-[13px]" onClick={() => setSetup(p.id)}>
                      {t("setup")}
                    </Button>
                  )}
                  {(cloud || viaApp || serial) && (
                    <Button
                      className="h-9 px-3 text-[13px]"
                      disabled={testing !== null}
                      onClick={() => void test(p)}
                    >
                      {t("test")}
                    </Button>
                  )}
                  {canManage && (
                    <>
                      <Button className="h-9 px-3 text-[13px]" onClick={() => setEditing(p)}>
                        {t("edit")}
                      </Button>
                      <ConfirmButton
                        className="h-9 px-3 text-[13px] text-brand"
                        label={t("delete")}
                        message={t("deleteConfirm", { name: p.name })}
                        confirmLabel={t("delete")}
                        cancelLabel={tc("common.cancel")}
                        onConfirm={() => void remove(p)}
                      />
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {canManage && (
        <Button variant="dark" className="h-11 px-5" onClick={() => setEditing("new")}>
          + {t("add")}
        </Button>
      )}
      {editing && (
        <PrinterDialog
          printer={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async (id, showSetup) => {
            setEditing(null);
            await load();
            if (showSetup) setSetup(id);
          }}
        />
      )}
      {setupPrinter && (
        <SetupDialog printer={setupPrinter} onClose={() => setSetup(null)} onChanged={load} />
      )}
    </Section>
  );
}

function PrinterDialog({
  printer,
  onClose,
  onSaved,
}: {
  printer: PrinterDto | null;
  onClose: () => void;
  onSaved: (id: string, showSetup: boolean) => Promise<void>;
}) {
  const t = useTranslations("printers");
  const tc = useTranslations();
  const initial = printer ? modelOf(printer.model) : undefined;
  const [brand, setBrand] = useState<PrinterBrand>(initial?.brand ?? "epson");
  const [model, setModel] = useState<string>(
    initial?.code ?? PRINTER_MODELS.find((m) => m.brand === "epson")?.code ?? "",
  );
  const [name, setName] = useState(printer?.name ?? "");
  const [paper, setPaper] = useState<string>(String(printer?.paperMm ?? 80));
  const [isDefault, setIsDefault] = useState(printer?.isDefault ?? false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const m = modelOf(model);
  const brandModels = PRINTER_MODELS.filter((x) => x.brand === brand);
  const connections = [...new Set(brandModels.map((x) => x.connection))];
  const conn: PrinterConnection | undefined = m?.connection;
  const models = brandModels.filter((x) => x.connection === conn);
  const paperMm = Number(paper);
  const paperOk = m
    ? m.paperMm.length > 0
      ? m.paperMm.includes(paperMm)
      : Number.isInteger(paperMm) && paperMm >= 30 && paperMm <= 120
    : false;

  function pickModel(code: string) {
    setModel(code);
    const next = modelOf(code);
    if (next && next.paperMm.length > 0 && !next.paperMm.includes(Number(paper)))
      setPaper(String(next.paperMm[0]));
  }

  async function save() {
    if (!m || !name.trim() || !paperOk) return;
    setSaving(true);
    setError(null);
    const body = { name: name.trim(), model, paperMm, isDefault };
    try {
      if (printer) {
        await staffApi.send("PUT", `/printers/${printer.id}`, {
          ...body,
          version: printer.version,
        });
        await onSaved(printer.id, false);
      } else {
        const { id } = await staffApi.send<{ id: string }>("POST", "/printers", body);
        await onSaved(id, m.connection !== "browser");
      }
    } catch (err) {
      const code = err instanceof ApiError ? err.code : "";
      setError(
        code === "unsupported_paper_width" || code === "unknown_printer_model"
          ? t(`errors.${code}`)
          : tc(errorKey(err)),
      );
      setSaving(false);
    }
  }

  return (
    <Dialog title={printer ? t("edit") : t("add")} onClose={() => !saving && onClose()} wide>
      <div className="space-y-3">
        <label className="block text-[14px] font-medium">
          {t("brand")}
          <select
            value={brand}
            onChange={(e) => {
              const b = e.target.value as PrinterBrand;
              setBrand(b);
              const first = PRINTER_MODELS.find((x) => x.brand === b);
              if (first) pickModel(first.code);
            }}
            className={INPUT}
          >
            {BRANDS.map((b) => (
              <option key={b} value={b}>
                {t(`brands.${b}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-[14px] font-medium">
          {t("connectionLabel")}
          <select
            value={conn ?? ""}
            onChange={(e) => {
              const first = brandModels.find((x) => x.connection === e.target.value);
              if (first) pickModel(first.code);
            }}
            className={INPUT}
          >
            {connections.map((c) => (
              <option key={c} value={c}>
                {t(`connectionKind.${c}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-[14px] font-medium">
          {t("model")}
          <select value={model} onChange={(e) => pickModel(e.target.value)} className={INPUT}>
            {models.map((x) => (
              <option key={x.code} value={x.code}>
                {x.brand === "other" ? t(`otherModels.${x.connection}`) : x.name}
              </option>
            ))}
          </select>
        </label>
        {m && <p className="text-[12px] text-muted">{t(`connection.${m.connection}`)}</p>}
        <label className="block text-[14px] font-medium">
          {t("name")}
          <input
            value={name}
            maxLength={40}
            placeholder={t("namePlaceholder")}
            onChange={(e) => setName(e.target.value)}
            className={INPUT}
          />
        </label>
        <div className="text-[14px] font-medium">
          {t("paper")}
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {(m && m.paperMm.length > 0 ? m.paperMm : [58, 80]).map((w) => (
              <button
                key={w}
                type="button"
                aria-pressed={paperMm === w}
                onClick={() => setPaper(String(w))}
                className={`h-10 rounded-full border px-4 text-[14px] font-semibold ${paperMm === w ? "border-ink bg-ink text-white" : "border-line text-ink-2"}`}
              >
                {w}mm
              </button>
            ))}
            {m && m.paperMm.length === 0 && (
              <label className="flex items-center gap-1.5 font-normal">
                {t("paperCustom")}
                <input
                  type="number"
                  min={30}
                  max={120}
                  value={paper}
                  onChange={(e) => setPaper(e.target.value)}
                  className="h-10 w-20 rounded-[10px] border border-line px-2 text-right"
                />
                mm
              </label>
            )}
          </div>
        </div>
        <label className="flex items-center gap-2 text-[14px]">
          <input
            type="checkbox"
            checked={isDefault}
            onChange={(e) => setIsDefault(e.target.checked)}
          />
          {t("default")}
        </label>
        {error && <Banner>{error}</Banner>}
        <div className="grid grid-cols-2 gap-2 pt-1">
          <Button className="h-12" onClick={onClose} disabled={saving}>
            {tc("common.cancel")}
          </Button>
          <Button
            variant="dark"
            className="h-12"
            disabled={saving || !name.trim() || !paperOk}
            onClick={() => void save()}
          >
            {tc("common.save")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function SetupDialog({
  printer,
  onClose,
  onChanged,
}: {
  printer: PrinterDto;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const t = useTranslations("printers");
  const tc = useTranslations();
  const m = modelOf(printer.model);
  const url = printerUrl(printer);
  const [copied, setCopied] = useState(false);
  const app = m && isDeviceConnection(m.connection) ? m.connection : null;
  const [error, setError] = useState<string | null>(null);
  const steps = m?.connection === "epson_sdp" ? "epson" : "star";

  async function newUrl() {
    try {
      await staffApi.send("PUT", `/printers/${printer.id}`, {
        name: printer.name,
        model: printer.model,
        paperMm: printer.paperMm,
        version: printer.version,
        newToken: true,
      });
      await onChanged();
    } catch (err) {
      setError(tc(errorKey(err)));
    }
  }

  if (app)
    return (
      <Dialog title={t("setupTitle", { name: printer.name })} onClose={onClose} wide>
        <div className="space-y-4 text-[14px]">
          <p className="text-ink-2">
            {t("appIntro", { model: m?.name ?? printer.model, app: t(`apps.${app}`) })}
          </p>
          <ol className="list-decimal space-y-1.5 pl-5 text-ink-2">
            {[1, 2, 3, 4].map((n) => (
              <li key={n}>{t(`appSteps.${app}.${String(n)}`)}</li>
            ))}
          </ol>
          <div className="flex flex-wrap gap-2">
            {APPS[app].ios && (
              <a
                href={APPS[app].ios}
                target="_blank"
                rel="noreferrer"
                className="flex h-11 items-center rounded-[12px] border border-line px-4 font-semibold"
              >
                {t("appStore")}
              </a>
            )}
            <a
              href={APPS[app].android}
              target="_blank"
              rel="noreferrer"
              className="flex h-11 items-center rounded-[12px] border border-line px-4 font-semibold"
            >
              {t("googlePlay")}
            </a>
          </div>
          <p className="rounded-[10px] bg-chip px-3 py-2 text-[13px]">{t(`appNote.${app}`)}</p>
          <div className="flex justify-end">
            <Button variant="dark" className="h-11 px-6" onClick={onClose}>
              {tc("common.close")}
            </Button>
          </div>
        </div>
      </Dialog>
    );

  return (
    <Dialog title={t("setupTitle", { name: printer.name })} onClose={onClose} wide>
      <div className="space-y-4 text-[14px]">
        <p className="text-ink-2">{t("setupIntro", { model: m?.name ?? printer.model })}</p>
        <ol className="list-decimal space-y-1.5 pl-5 text-ink-2">
          {[1, 2, 3, 4, 5].map((n) => (
            <li key={n}>{t(`steps.${steps}.${String(n)}`)}</li>
          ))}
        </ol>
        <div>
          <p className="text-[13px] font-semibold">{t("setupUrl")}</p>
          <div className="mt-1 flex gap-2">
            <input
              readOnly
              value={url ?? ""}
              onFocus={(e) => e.currentTarget.select()}
              className="h-11 min-w-0 flex-1 rounded-[10px] border border-line bg-panel px-3 font-mono text-[12px]"
            />
            <Button
              className="h-11 px-4"
              onClick={() => {
                if (!url) return;
                void navigator.clipboard.writeText(url).then(() => setCopied(true));
              }}
            >
              {copied ? t("copied") : t("copy")}
            </Button>
          </div>
          <p className="mt-1 text-[12px] text-muted">{t("urlSecret")}</p>
        </div>
        <p className="rounded-[10px] bg-chip px-3 py-2 text-[13px]">
          {printer.online
            ? t("statusOnline")
            : printer.lastSeenAt
              ? t("offlineSince", { time: new Date(printer.lastSeenAt).toLocaleString() })
              : t("statusWaiting")}
        </p>
        {error && <Banner>{error}</Banner>}
        <div className="flex flex-wrap justify-between gap-2">
          <ConfirmButton
            className="h-11 px-4"
            label={t("newUrl")}
            message={t("newUrlConfirm")}
            confirmLabel={t("newUrl")}
            cancelLabel={tc("common.cancel")}
            onConfirm={() => void newUrl()}
          />
          <Button variant="dark" className="h-11 px-6" onClick={onClose}>
            {tc("common.close")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
