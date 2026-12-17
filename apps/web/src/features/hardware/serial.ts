/**
 * Web Serial transport: ESC/POS printers a PC browser (Chrome or Edge on Windows, macOS or Linux) can reach as a
 * serial port: USB printers set to a virtual COM port (e.g. Epson TM Virtual Port Driver, Citizen / Bixolon virtual
 * COM drivers), RS-232 printers, Bluetooth printers paired as a COM port. Safari, Firefox and iPad / iPhone browsers
 * have no Web Serial.
 *
 * The browser asks the person to pick the port once (that is the device "discovery"); the site may then reopen it
 * without asking. The choice is remembered on this device only. Writes are serialized so a receipt and a drawer
 * command never interleave.
 */

/** The slice of the Web Serial API used here (lib.dom has no types for it yet). */
export interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  getInfo(): { usbVendorId?: number; usbProductId?: number };
}
export interface SerialLike {
  requestPort(options?: { filters?: { usbVendorId: number }[] }): Promise<SerialPortLike>;
  getPorts(): Promise<SerialPortLike[]>;
}

export interface SavedPort {
  usbVendorId: number | null;
  usbProductId: number | null;
  baudRate: number;
}

const KEY = "rp.serialPrinter.v1";
export const BAUD_RATES = [9600, 19200, 38400, 115200] as const;
const WRITE_TIMEOUT_MS = 10_000;
const READ_TIMEOUT_MS = 800;

function serialApi(): SerialLike | null {
  if (typeof navigator === "undefined") return null;
  const s = (navigator as Navigator & { serial?: SerialLike }).serial;
  return s ?? null;
}

export function serialSupported(): boolean {
  return serialApi() !== null && typeof window !== "undefined" && window.isSecureContext;
}

export function loadSavedPort(): SavedPort | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<SavedPort> | null;
    if (!raw) return null;
    const baudRate = BAUD_RATES.includes(raw.baudRate as (typeof BAUD_RATES)[number])
      ? (raw.baudRate as number)
      : 9600;
    return {
      usbVendorId: typeof raw.usbVendorId === "number" ? raw.usbVendorId : null,
      usbProductId: typeof raw.usbProductId === "number" ? raw.usbProductId : null,
      baudRate,
    };
  } catch {
    return null;
  }
}

export function savePort(p: SavedPort | null): void {
  try {
    if (p) localStorage.setItem(KEY, JSON.stringify(p));
    else localStorage.removeItem(KEY);
  } catch {
    /* private mode: chosen again next time */
  }
}

/** Opens the browser's port picker (must run from a tap). Remembers the choice on this device. */
export async function choosePort(baudRate: number): Promise<SavedPort> {
  const api = serialApi();
  if (!api) throw new SerialError("unsupported");
  let port: SerialPortLike;
  try {
    port = await api.requestPort();
  } catch {
    throw new SerialError("not_chosen");
  }
  const info = port.getInfo();
  const saved = {
    usbVendorId: info.usbVendorId ?? null,
    usbProductId: info.usbProductId ?? null,
    baudRate,
  };
  savePort(saved);
  return saved;
}

export class SerialError extends Error {
  constructor(
    readonly code: "unsupported" | "not_chosen" | "not_found" | "busy" | "timeout" | "write_failed",
  ) {
    super(code);
  }
}

/** The remembered port among those this site may open without asking. */
export async function findSavedPort(api: SerialLike | null = serialApi()): Promise<SerialPortLike> {
  if (!api) throw new SerialError("unsupported");
  const saved = loadSavedPort();
  if (!saved) throw new SerialError("not_chosen");
  const ports = await api.getPorts();
  const match =
    ports.find((p) => {
      const i = p.getInfo();
      return (
        saved.usbVendorId !== null &&
        i.usbVendorId === saved.usbVendorId &&
        i.usbProductId === saved.usbProductId
      );
    }) ?? (saved.usbVendorId === null && ports.length === 1 ? ports[0] : undefined);
  if (!match) throw new SerialError("not_found");
  return match;
}

let chain: Promise<unknown> = Promise.resolve();
/** Runs `fn` with the port open, one at a time across the page. */
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

async function withPort<T>(
  baudRate: number,
  fn: (port: SerialPortLike) => Promise<T>,
  api: SerialLike | null = serialApi(),
): Promise<T> {
  return exclusive(async () => {
    const port = await findSavedPort(api);
    try {
      await port.open({ baudRate });
    } catch {
      // Another tab or program (e.g. the printer driver) holds the port.
      throw new SerialError("busy");
    }
    try {
      return await fn(port);
    } finally {
      await port.close().catch(() => undefined);
    }
  });
}

function timeout<T>(p: Promise<T>, ms: number, code: SerialError["code"]): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(() => {
        reject(new SerialError(code));
      }, ms),
    ),
  ]);
}

/**
 * Writes the bytes to the printer. Resolving means the bytes left this computer: it does NOT mean the printer
 * printed (a serial line gives no such confirmation).
 */
export function writeBytes(bytes: Uint8Array, api?: SerialLike | null): Promise<void> {
  const baud = loadSavedPort()?.baudRate ?? 9600;
  return withPort(
    baud,
    async (port) => {
      const writer = port.writable?.getWriter();
      if (!writer) throw new SerialError("write_failed");
      try {
        await timeout(writer.write(bytes), WRITE_TIMEOUT_MS, "timeout");
      } catch (err) {
        throw err instanceof SerialError ? err : new SerialError("write_failed");
      } finally {
        writer.releaseLock();
      }
    },
    api,
  );
}

/** Sends real-time status requests and collects one reply byte each (null when the printer does not answer). */
export function queryBytes(
  requests: readonly Uint8Array[],
  api?: SerialLike | null,
): Promise<(number | null)[]> {
  const baud = loadSavedPort()?.baudRate ?? 9600;
  return withPort(
    baud,
    async (port) => {
      const writer = port.writable?.getWriter();
      const reader = port.readable?.getReader();
      if (!writer || !reader) throw new SerialError("write_failed");
      const out: (number | null)[] = [];
      try {
        for (const req of requests) {
          await writer.write(req);
          try {
            const { value } = await timeout(reader.read(), READ_TIMEOUT_MS, "timeout");
            out.push(value && value.length > 0 ? (value[value.length - 1] ?? null) : null);
          } catch {
            out.push(null);
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
        writer.releaseLock();
      }
      return out;
    },
    api,
  );
}
