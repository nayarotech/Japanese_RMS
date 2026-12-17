/**
 * Mock hardware environment for tests and for developing new adapters without equipment. It simulates the server
 * rules the flows rely on (one claim per drawer operation, original vs reprint, one automatic print per receipt),
 * a serial port (records every byte written, can fail or answer status requests) and maker-app navigation (records
 * URLs). Passing tests against it prove our logic and byte formats, NOT that any real printer or drawer works.
 */
import type {
  DrawerOperationDto,
  HardwareChannel,
  HardwareOpState,
  PrintJobDto,
  ReceiptDto,
  ReceiptPrintDto,
} from "@restaurant-platform/contracts";
import { ApiError } from "../../lib/api";
import type { RenderedJob } from "../receipt/render";
import type { FlowDeps } from "./flows";

export interface MockCall {
  method: string;
  path: string;
  body?: unknown;
}

export interface MockHardware extends FlowDeps {
  calls: MockCall[];
  /** Every serial write, in order. */
  serialWrites: Uint8Array[];
  /** Every maker-app URL opened, in order. */
  navigations: string[];
  /** Order of reports and navigations (to check that hand-overs are recorded before leaving the page). */
  timeline: string[];
  drawerOps: Map<string, DrawerOperationDto>;
  prints: ReceiptPrintDto[];
  /** Cloud job final status the mock printer reports. */
  cloudOutcome: "printed" | "failed" | "never";
  serialFails: boolean;
  serialStatus: (number | null)[];
}

export function mockReceipt(id = "00000000-0000-7000-8000-00000000000a"): ReceiptDto {
  return {
    id,
    receiptNo: 12,
    issuedAt: "2026-12-16T03:00:00.000Z",
    tableSessionId: "00000000-0000-7000-8000-00000000000b",
    paymentId: "00000000-0000-7000-8000-00000000000c",
    body: {
      brandName: "Brand",
      locationName: "渋谷店",
      header: null,
      footer: "ありがとうございました",
      timeZone: "Asia/Tokyo",
      tableName: "A1",
      slipNo: 3,
      issuedAt: "2026-12-16T03:00:00.000Z",
      lines: [
        {
          nameJa: "醤油ラーメン",
          nameEn: "Shoyu ramen",
          note: null,
          unitPriceYen: 980,
          quantity: 2,
          lineTotalYen: 1960,
          taxRateBp: 1000,
        },
      ],
      subtotalYen: 1960,
      taxBreakdown: [{ rateBp: 1000, baseYen: 1960, taxYen: 178 }],
      taxTotalYen: 178,
      totalYen: 1960,
      pricesIncludeTax: true,
      payment: { method: "cash", amountReceivedYen: 2000, changeYen: 40 },
    },
  };
}

export function mockDrawerOp(
  channel: HardwareChannel,
  id = "00000000-0000-7000-8000-0000000000d1",
): DrawerOperationDto {
  return {
    id,
    terminalId: "00000000-0000-7000-8000-0000000000e1",
    printerId: "00000000-0000-7000-8000-0000000000f1",
    reason: "sale",
    paymentId: "00000000-0000-7000-8000-00000000000c",
    channel,
    state: "queued",
    pin: "pin2",
    error: null,
    createdAt: "2026-12-16T03:00:00.000Z",
    requestedBy: null,
  };
}

/** An 8 × 2 dot image (enough for byte-level assertions). */
export const TINY_JOB: RenderedJob = {
  widthDots: 8,
  heightDots: 2,
  raster: Uint8Array.of(0xff, 0x81),
  deflated: Uint8Array.of(0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01),
};

export function createMockHardware(): MockHardware {
  let seq = 0;
  const newId = () => `00000000-0000-7000-8000-${String(++seq).padStart(12, "0")}`;
  const jobs = new Map<string, { status: PrintJobDto["status"]; polls: number }>();
  const m: MockHardware = {
    calls: [],
    serialWrites: [],
    navigations: [],
    timeline: [],
    drawerOps: new Map(),
    prints: [],
    cloudOutcome: "printed",
    serialFails: false,
    serialStatus: [0x16, 0x12, 0x12],
    cloudFollowMs: 150,
    sleep: () => Promise.resolve(),
    navigate(url) {
      m.navigations.push(url);
      m.timeline.push(`navigate:${url.split(":")[0] ?? ""}`);
    },
    render: (_receipt, _paperMm, mark) => {
      m.timeline.push(mark ? `render:reprint#${String(mark.copyNo)}` : "render:original");
      return Promise.resolve(TINY_JOB);
    },
    serial: {
      write(bytes) {
        if (m.serialFails) return Promise.reject(new Error("port gone"));
        m.serialWrites.push(bytes);
        return Promise.resolve();
      },
      query(requests) {
        return Promise.resolve(requests.map((_, i) => m.serialStatus[i] ?? null));
      },
    },
    api: {
      get<T>(path: string): Promise<T> {
        m.calls.push({ method: "GET", path });
        const job = /^\/print-jobs\/(.+)$/.exec(path)?.[1];
        if (job) {
          const j = jobs.get(job);
          if (!j) return Promise.reject(new ApiError(404, "not_found", "nf"));
          j.polls += 1;
          if (j.polls >= 2 && m.cloudOutcome !== "never") j.status = m.cloudOutcome;
          return Promise.resolve({ id: job, status: j.status, error: null } as T);
        }
        const op = /^\/drawer-operations\/(.+)$/.exec(path)?.[1];
        if (op) {
          const o = m.drawerOps.get(op);
          if (!o) return Promise.reject(new ApiError(404, "not_found", "nf"));
          // The mock printer collects and confirms the cloud drawer pulse on the second look.
          if (o.channel === "cloud" && o.state === "queued") o.state = "sent";
          else if (o.channel === "cloud" && o.state === "sent")
            o.state =
              m.cloudOutcome === "printed"
                ? "confirmed"
                : m.cloudOutcome === "failed"
                  ? "failed"
                  : "sent";
          return Promise.resolve({ ...o } as T);
        }
        return Promise.reject(new ApiError(404, "not_found", path));
      },
      send<T>(method: "POST" | "PUT", path: string, body?: unknown): Promise<T> {
        m.calls.push({ method, path, body });
        const claim = /^\/drawer-operations\/(.+)\/claim$/.exec(path)?.[1];
        if (claim) {
          const o = m.drawerOps.get(claim);
          if (!o) return Promise.reject(new ApiError(404, "not_found", "nf"));
          const claimed = o.state === "queued" && o.channel !== "cloud";
          if (claimed) o.state = "processing";
          return Promise.resolve({ claimed, operation: { ...o } } as T);
        }
        const dReport = /^\/drawer-operations\/(.+)\/report$/.exec(path)?.[1];
        if (dReport) {
          const o = m.drawerOps.get(dReport);
          const state = (body as { state: HardwareOpState }).state;
          m.timeline.push(`report:drawer:${state}`);
          if (o) o.state = state;
          return Promise.resolve({ ...o } as T);
        }
        const pReport = /^\/receipt-prints\/(.+)\/report$/.exec(path)?.[1];
        if (pReport) {
          const p = m.prints.find((x) => x.id === pReport);
          const state = (body as { state: HardwareOpState }).state;
          m.timeline.push(`report:print:${state}`);
          if (p) p.state = state;
          return Promise.resolve({ ...p } as T);
        }
        const receipt = /^\/receipts\/(.+)\/prints$/.exec(path)?.[1];
        if (receipt) {
          const b = body as { channel: HardwareChannel; printerId: string | null; auto: boolean };
          const mine = m.prints.filter((p) => p.receiptId === receipt);
          if (b.auto && mine.some((p) => p.auto))
            return Promise.reject(new ApiError(409, "already_auto_printed", "printed"));
          const hasOriginal = mine.some((p) => p.state !== "failed");
          const print: ReceiptPrintDto = {
            id: newId(),
            receiptId: receipt,
            kind: hasOriginal ? "reprint" : "original",
            copyNo: hasOriginal ? Math.max(0, ...mine.map((p) => p.copyNo)) + 1 : 0,
            channel: b.channel,
            state:
              b.channel === "dialog" ? "sent" : b.channel === "cloud" ? "queued" : "processing",
            auto: b.auto,
            printerId: b.printerId,
            error: null,
            createdAt: "2026-12-16T03:05:00.000Z",
          };
          m.prints.push(print);
          return Promise.resolve({ ...print } as T);
        }
        const jobFor = /^\/printers\/(.+)\/jobs$/.exec(path)?.[1];
        if (jobFor) {
          const id = newId();
          jobs.set(id, { status: "queued", polls: 0 });
          return Promise.resolve({ id, status: "queued", error: null } as T);
        }
        return Promise.reject(new ApiError(404, "not_found", path));
      },
    },
  };
  return m;
}
