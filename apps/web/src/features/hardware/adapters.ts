/**
 * Hardware adapters: one per way a terminal reaches its receipt printer (and the drawer on its drawer-kick port).
 *
 *   cloud       Epson Server Direct Print / Star CloudPRNT: the printer polls our server. The SERVER queues drawer
 *               commands (at payment time) and the printer confirms each job.
 *   device_app  The maker's free app on the tablet (PassPRNT, TM Print Assistant, SII URL Print Agent, RawBT),
 *               opened by a URL; needs a tap; the app returns to the page with the result (RawBT never does).
 *   serial      Web Serial ESC/POS from a PC browser: unattended, but a serial line never confirms printing.
 *   dialog      The browser's print dialog (any printer with an OS driver): nothing can be confirmed, no drawer.
 *
 * Every adapter offers the same operations; what each can confirm comes from `capabilities` (documented maker
 * behaviour, see packages/contracts connectionCapabilities). No adapter reports `confirmed` unless the device did.
 */
import {
  type ConnectionCapabilities,
  type DrawerPin,
  type HardwareChannel,
  type HardwareOpState,
  type PrintJobDto,
  type PrinterDto,
  type PrinterModel,
  PRINTER_MODELS,
  channelOf,
  connectionCapabilities,
} from "@restaurant-platform/contracts";
import type { RenderedJob } from "../receipt/render";
import { toBase64 } from "../receipt/render";
import {
  type DeviceCallback,
  type DeviceConnection,
  deviceDrawerLink,
  deviceLink,
  isDeviceConnection,
} from "../receipt/device";
import {
  STATUS_OFFLINE,
  STATUS_PAPER,
  STATUS_PRINTER,
  drawerBytes,
  isStatusByte,
  parseStatus,
  receiptBytes,
} from "./escpos";
import { SerialError } from "./serial";

export interface HwResult {
  state: HardwareOpState;
  /** Machine code (printer / app / transport) for the troubleshooting text; null on success. */
  error: string | null;
}

export interface DeviceStatus {
  reachable: "yes" | "no" | "unknown";
  paper: "ok" | "near_end" | "out" | "unknown";
  coverOpen: boolean | null;
  /** Free text from the printer (Star status line) or the time it last called in. */
  detail: string | null;
}

export interface PrintRequest {
  job: RenderedJob;
  kind: "receipt" | "test";
  receiptId?: string;
  receiptPrintId?: string;
  /** Only for a CLAIMED drawer operation (sale or manual). A reprint never passes this. */
  drawer?: DrawerPin;
  /** Where a maker's app returns (device_app only). */
  callback?: DeviceCallback;
}

export interface PrinterAdapter {
  readonly channel: HardwareChannel;
  readonly capabilities: ConnectionCapabilities & {
    /** How the device is found: the printer calls in by itself, the browser's port picker, or the maker's app. */
    discovery: "printer_polls" | "port_picker" | "maker_app" | "os_driver";
  };
  printReceipt(req: PrintRequest): Promise<HwResult>;
  /** Device-executed channels only (cloud drawers are queued by the server). */
  openCashDrawer(pin: DrawerPin, callback?: DeviceCallback): Promise<HwResult>;
  testConnection(): Promise<HwResult>;
  getDeviceStatus(): Promise<DeviceStatus>;
}

/** What adapters need from the page (injected, so tests run with mocks and no hardware). */
export interface HardwareEnv {
  api: {
    get<T>(path: string): Promise<T>;
    send<T>(method: "POST" | "PUT", path: string, body?: unknown): Promise<T>;
  };
  /** Leaves the page for a maker's app URL. */
  navigate(url: string): void;
  serial: {
    write(bytes: Uint8Array): Promise<void>;
    query(requests: readonly Uint8Array[]): Promise<(number | null)[]>;
  };
  sleep(ms: number): Promise<void>;
  /** How long to follow a cloud job before reporting `sent` (printers poll every few seconds). */
  cloudFollowMs?: number;
}

const JOB_STATE: Record<string, HardwareOpState> = {
  queued: "queued",
  sent: "sent",
  printed: "confirmed",
  failed: "failed",
  unknown: "unknown",
};

export function cloudAdapter(env: HardwareEnv, printer: PrinterDto): PrinterAdapter {
  const caps = connectionCapabilities(modelConnection(printer));
  return {
    channel: "cloud",
    capabilities: { ...caps, discovery: "printer_polls" },
    async printReceipt(req) {
      const created = await env.api.send<PrintJobDto>("POST", `/printers/${printer.id}/jobs`, {
        kind: req.kind,
        receiptId: req.receiptId ?? null,
        receiptPrintId: req.receiptPrintId ?? null,
        widthDots: req.job.widthDots,
        heightDots: req.job.heightDots,
        rasterDeflateBase64: toBase64(req.job.deflated),
      });
      return followJob(env, created.id);
    },
    openCashDrawer() {
      // Never from the browser: the server queues cloud drawer commands so they cannot be duplicated.
      return Promise.resolve({ state: "failed", error: "server_queued_only" });
    },
    testConnection() {
      return Promise.resolve<HwResult>(
        printer.online
          ? { state: "confirmed", error: null }
          : { state: "failed", error: printer.lastSeenAt ? "offline" : "never_connected" },
      );
    },
    getDeviceStatus() {
      return Promise.resolve({
        reachable: printer.online ? "yes" : "no",
        paper: "unknown",
        coverOpen: null,
        detail: printer.lastSeenAt,
      });
    },
  };
}

/** Follows a cloud job until the printer reports back or `cloudFollowMs` passes (then it is `sent` / `queued`). */
export async function followJob(env: HardwareEnv, jobId: string): Promise<HwResult> {
  const until = Date.now() + (env.cloudFollowMs ?? 25_000);
  let last: PrintJobDto = { id: jobId, status: "queued", error: null };
  while (Date.now() < until) {
    await env.sleep(1000);
    last = await env.api.get<PrintJobDto>(`/print-jobs/${jobId}`);
    if (last.status === "printed" || last.status === "failed" || last.status === "unknown") break;
  }
  return { state: JOB_STATE[last.status] ?? "unknown", error: last.error };
}

export function deviceAppAdapter(
  env: HardwareEnv,
  printer: PrinterDto,
  connection: DeviceConnection,
): PrinterAdapter {
  const caps = connectionCapabilities(connection);
  return {
    channel: "device_app",
    capabilities: { ...caps, discovery: "maker_app" },
    printReceipt(req) {
      const opts: Parameters<typeof deviceLink>[3] = {};
      if (req.callback) opts.callback = req.callback;
      if (req.drawer && caps.drawer && caps.pins.includes(req.drawer)) opts.drawer = req.drawer;
      env.navigate(deviceLink(connection, req.job, printer.paperMm, opts));
      // The app reports back by reopening the page (RawBT never does): handed over is all we know now.
      return Promise.resolve({ state: "sent", error: null });
    },
    openCashDrawer(pin, callback) {
      const url = deviceDrawerLink(connection, pin, callback ?? { path: window.location.pathname });
      if (!url) return Promise.resolve({ state: "failed", error: "drawer_needs_print" });
      env.navigate(url);
      return Promise.resolve({ state: "sent", error: null });
    },
    testConnection() {
      // Only a test print can tell (Settings → test print).
      return Promise.resolve({ state: "unknown", error: "use_test_print" });
    },
    getDeviceStatus() {
      return Promise.resolve({
        reachable: "unknown",
        paper: "unknown",
        coverOpen: null,
        detail: null,
      });
    },
  };
}

function serialFailure(err: unknown): HwResult {
  return {
    state: "failed",
    error: err instanceof SerialError ? `serial_${err.code}` : "serial_write_failed",
  };
}

export function serialAdapter(env: HardwareEnv): PrinterAdapter {
  const caps = connectionCapabilities("escpos_serial");
  return {
    channel: "serial",
    capabilities: { ...caps, discovery: "port_picker" },
    async printReceipt(req) {
      try {
        await env.serial.write(receiptBytes(req.job, req.drawer ? { drawer: req.drawer } : {}));
        // The bytes left this computer; a serial printer never confirms that it printed.
        return { state: "sent", error: null };
      } catch (err) {
        return serialFailure(err);
      }
    },
    async openCashDrawer(pin) {
      try {
        await env.serial.write(drawerBytes(pin));
        return { state: "sent", error: null };
      } catch (err) {
        return serialFailure(err);
      }
    },
    async testConnection() {
      const s = await this.getDeviceStatus();
      if (s.reachable === "yes") return { state: "confirmed", error: null };
      return { state: "failed", error: s.reachable === "no" ? "no_reply" : "serial_not_found" };
    },
    async getDeviceStatus() {
      try {
        const [p, o, r] = await env.serial.query([STATUS_PRINTER, STATUS_OFFLINE, STATUS_PAPER]);
        if (p == null || !isStatusByte(p))
          return { reachable: "no", paper: "unknown", coverOpen: null, detail: null };
        const st = parseStatus(
          p,
          o != null && isStatusByte(o) ? o : 0x12,
          r != null && isStatusByte(r) ? r : 0x12,
        );
        return {
          reachable: st.offline ? "no" : "yes",
          paper: r != null && isStatusByte(r) ? st.paper : "unknown",
          coverOpen: o != null && isStatusByte(o) ? st.coverOpen : null,
          detail: null,
        };
      } catch {
        return { reachable: "unknown", paper: "unknown", coverOpen: null, detail: null };
      }
    },
  };
}

/** The print dialog: printing happens in the page (see the receipt screen); this adapter only describes it. */
export const dialogAdapter: PrinterAdapter = {
  channel: "dialog",
  capabilities: { ...connectionCapabilities("browser"), discovery: "os_driver" },
  printReceipt() {
    return Promise.resolve({ state: "sent", error: null });
  },
  openCashDrawer() {
    return Promise.resolve({ state: "failed", error: "drawer_unsupported" });
  },
  testConnection() {
    return Promise.resolve({ state: "unknown", error: "use_test_print" });
  },
  getDeviceStatus() {
    return Promise.resolve({
      reachable: "unknown",
      paper: "unknown",
      coverOpen: null,
      detail: null,
    });
  },
};

export function modelOfPrinter(p: PrinterDto): PrinterModel | undefined {
  return PRINTER_MODELS.find((m) => m.code === p.model);
}
function modelConnection(p: PrinterDto) {
  return modelOfPrinter(p)?.connection;
}

/** The adapter for a printer (null printer: this device's print dialog). */
export function adapterFor(env: HardwareEnv, printer: PrinterDto | null): PrinterAdapter {
  if (!printer) return dialogAdapter;
  const connection = modelConnection(printer);
  const channel = channelOf(connection);
  if (channel === "cloud") return cloudAdapter(env, printer);
  if (channel === "serial") return serialAdapter(env);
  if (isDeviceConnection(connection)) return deviceAppAdapter(env, printer, connection);
  return dialogAdapter;
}
