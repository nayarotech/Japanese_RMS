import type { PaymentHardwareDto, PrinterDto } from "@restaurant-platform/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import { printReceipt, runSaleHardware } from "./flows";
import { createMockHardware, mockDrawerOp, mockReceipt } from "./mock";

beforeAll(() => {
  (globalThis as { window?: unknown }).window = {
    location: { origin: "https://pos.example", pathname: "/checkout/s1", href: "" },
  };
});

const printer = (model: string, online = true): PrinterDto => ({
  id: "00000000-0000-7000-8000-0000000000f1",
  name: "Register",
  model,
  paperMm: 80,
  isDefault: true,
  lastSeenAt: online ? "2026-12-16T03:00:00.000Z" : null,
  online,
  version: 1,
  deviceToken: null,
});

const hasPulse = (b: Uint8Array) => b.some((x, i) => x === 0x1b && b[i + 1] === 0x70);

function sale(
  m: ReturnType<typeof createMockHardware>,
  channel: "cloud" | "device_app" | "serial",
  autoPrint = true,
) {
  const op = mockDrawerOp(channel);
  m.drawerOps.set(op.id, { ...op });
  const hardware: PaymentHardwareDto = {
    terminalId: op.terminalId,
    drawer: op,
    drawerSkipped: null,
    autoPrint,
  };
  return hardware;
}

describe("after a cash payment", () => {
  it("cloud printer: the page only watches the server-queued drawer and prints the receipt once", async () => {
    const m = createMockHardware();
    const updates: unknown[] = [];
    const res = await runSaleHardware(m, {
      hardware: sale(m, "cloud"),
      receipt: mockReceipt(),
      printer: printer("epson_tm_m30iii"),
      callbackPath: "/receipts/x",
      onProgress: (p) => updates.push(p),
    });
    expect(res.drawer?.state).toBe("confirmed");
    expect(res.receipt?.state).toBe("confirmed");
    expect(m.calls.some((c) => c.path.endsWith("/claim"))).toBe(false);
    expect(m.prints).toHaveLength(1);
    expect(m.prints[0]).toMatchObject({ kind: "original", auto: true });
    expect(updates.length).toBeGreaterThan(0);
  });

  it("serial printer: claims the drawer, pulses BEFORE the receipt in one write, reports 'sent' (never 'confirmed')", async () => {
    const m = createMockHardware();
    const res = await runSaleHardware(m, {
      hardware: sale(m, "serial"),
      receipt: mockReceipt(),
      printer: printer("other_escpos_serial"),
      callbackPath: "/receipts/x",
      onProgress: () => undefined,
    });
    expect(m.serialWrites).toHaveLength(1);
    const bytes = Array.from(m.serialWrites[0]!);
    expect(bytes.slice(0, 7)).toEqual([0x1b, 0x40, 0x1b, 0x70, 0, 50, 250]);
    expect(res.drawer?.state).toBe("sent");
    expect(res.receipt?.state).toBe("sent");
    expect(m.timeline).toEqual(expect.arrayContaining(["report:print:sent", "report:drawer:sent"]));
  });

  it("a reload / second tab after the sale opens nothing and prints nothing again", async () => {
    const m = createMockHardware();
    const hardware = sale(m, "serial");
    const args = {
      hardware,
      receipt: mockReceipt(),
      printer: printer("other_escpos_serial"),
      callbackPath: "/receipts/x",
      onProgress: () => undefined,
    };
    await runSaleHardware(m, args);
    const again = await runSaleHardware(m, args);
    expect(m.serialWrites).toHaveLength(1);
    expect(again.receipt?.state).toBe("already_printed");
    expect(m.drawerOps.get(hardware.drawer!.id)?.state).toBe("sent");
  });

  it("maker app (PassPRNT): one URL with drawer=ahead, hand-over recorded before leaving the page", async () => {
    const m = createMockHardware();
    await runSaleHardware(m, {
      hardware: sale(m, "device_app"),
      receipt: mockReceipt(),
      printer: printer("star_mc_print3_app"),
      callbackPath: "/receipts/x",
      onProgress: () => undefined,
    });
    expect(m.navigations).toHaveLength(1);
    expect(m.navigations[0]).toContain("drawer=ahead");
    expect(m.timeline.indexOf("report:print:sent")).toBeLessThan(
      m.timeline.indexOf("navigate:starpassprnt"),
    );
    expect(m.timeline.indexOf("report:drawer:sent")).toBeLessThan(
      m.timeline.indexOf("navigate:starpassprnt"),
    );
  });

  it("automatic printing off: opens only the drawer (nothing printed)", async () => {
    const m = createMockHardware();
    const res = await runSaleHardware(m, {
      hardware: sale(m, "serial", false),
      receipt: mockReceipt(),
      printer: printer("other_escpos_serial"),
      callbackPath: "/receipts/x",
      onProgress: () => undefined,
    });
    expect(m.prints).toHaveLength(0);
    expect(Array.from(m.serialWrites[0]!)).toEqual([0x1b, 0x40, 0x1b, 0x70, 0, 50, 250]);
    expect(res.drawer?.state).toBe("sent");
  });

  it("a printer failure is reported as failed for both, and never touches the payment", async () => {
    const m = createMockHardware();
    m.serialFails = true;
    const res = await runSaleHardware(m, {
      hardware: sale(m, "serial"),
      receipt: mockReceipt(),
      printer: printer("other_escpos_serial"),
      callbackPath: "/receipts/x",
      onProgress: () => undefined,
    });
    expect(res.drawer?.state).toBe("failed");
    expect(res.receipt).toMatchObject({ state: "failed", error: "serial_write_failed" });
    expect(m.calls.some((c) => c.path.includes("checkout") || c.path.includes("payments"))).toBe(
      false,
    );
  });

  it("cloud printer offline: the drawer stays 'sent'/'queued', never shown as opened", async () => {
    const m = createMockHardware();
    m.cloudOutcome = "never";
    const res = await runSaleHardware(m, {
      hardware: sale(m, "cloud"),
      receipt: mockReceipt(),
      printer: printer("star_tsp100iv", false),
      callbackPath: "/receipts/x",
      onProgress: () => undefined,
    });
    expect(res.drawer?.state).not.toBe("confirmed");
    expect(res.receipt?.state).not.toBe("confirmed");
  });
});

describe("reprints", () => {
  it("are marked, numbered and never carry a drawer command", async () => {
    const m = createMockHardware();
    const p = printer("other_escpos_serial");
    const receipt = mockReceipt();
    await printReceipt(m, { receipt, printer: p, auto: true, callbackPath: "/r" });
    const second = await printReceipt(m, { receipt, printer: p, auto: false, callbackPath: "/r" });
    expect(second.kind === "done" && second.print).toMatchObject({ kind: "reprint", copyNo: 1 });
    expect(m.timeline).toEqual(expect.arrayContaining(["render:original", "render:reprint#1"]));
    expect(m.serialWrites.every((b) => !hasPulse(b))).toBe(true);

    const app = await printReceipt(m, {
      receipt,
      printer: printer("star_mc_print3_app"),
      auto: false,
      callbackPath: "/r",
    });
    expect(app.kind).toBe("done");
    expect(m.navigations.at(-1)).toContain("drawer=off");
    expect(m.drawerOps.size).toBe(0);
  });

  it("print-dialog printers hand back to the page with the print record (no image rendered)", async () => {
    const m = createMockHardware();
    const out = await printReceipt(m, {
      receipt: mockReceipt(),
      printer: null,
      auto: false,
      callbackPath: "/r",
    });
    expect(out).toMatchObject({ kind: "dialog", print: { channel: "dialog", kind: "original" } });
    expect(m.timeline.filter((x) => x.startsWith("render"))).toHaveLength(0);
  });
});

describe("online order cash (no receipt issued)", () => {
  it("maker app: only the drawer is opened (one claim, a drawer-only link), nothing is printed", async () => {
    const m = createMockHardware();
    const hardware = { ...sale(m, "device_app"), autoPrint: false };
    const res = await runSaleHardware(m, {
      hardware,
      receipt: null,
      printer: printer("star_mc_print3_app"),
      callbackPath: "/online",
      onProgress: () => undefined,
    });
    expect(m.prints).toHaveLength(0);
    expect(m.calls.filter((c) => c.path.endsWith("/claim"))).toHaveLength(1);
    expect(m.calls.some((c) => c.path.includes("/receipts/"))).toBe(false);
    expect(res.receipt).toBeNull();
    expect(res.drawer?.state).toBe("sent");
  });
});
