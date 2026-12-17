import { connectionCapabilities } from "@restaurant-platform/contracts";
import { describe, expect, it } from "vitest";
import { type PaymentForDrawer, hasCompletedCash, saleDrawerDecision } from "./drawer-policy.js";

const terminal = {
  autoDrawer: true,
  autoPrint: true,
  drawerConnection: "printer" as const,
  drawerPin: "pin2" as const,
};
const epson = connectionCapabilities("epson_sdp");
const cash = (
  amountYen: number,
  status: "completed" | "failed" | "cancelled" | "pending" = "completed",
) => ({
  method: "cash",
  amountYen,
  status,
});
const card = (amountYen: number) => ({ method: "card", amountYen, status: "completed" as const });
const payment = (
  tenders: PaymentForDrawer["tenders"],
  status: PaymentForDrawer["status"] = "completed",
) => ({
  status,
  tenders,
});

describe("hasCompletedCash", () => {
  it("cash payment: yes", () => expect(hasCompletedCash(payment([cash(1000)]))).toBe(true));
  it("cashless (card / QR / e-money): no", () => {
    expect(hasCompletedCash(payment([card(1000)]))).toBe(false);
    expect(hasCompletedCash(payment([{ method: "qr", amountYen: 500, status: "completed" }]))).toBe(
      false,
    );
  });
  it("split with a completed cash part: yes", () =>
    expect(hasCompletedCash(payment([card(700), cash(300)]))).toBe(true));
  it("split whose cash part failed or was cancelled: no", () => {
    expect(hasCompletedCash(payment([card(700), cash(300, "failed")]))).toBe(false);
    expect(hasCompletedCash(payment([card(700), cash(300, "cancelled")]))).toBe(false);
    expect(hasCompletedCash(payment([card(700), cash(300, "pending")]))).toBe(false);
  });
  it("failed, cancelled or pending payment: never, even with a cash tender", () => {
    for (const status of ["failed", "cancelled", "pending"] as const)
      expect(hasCompletedCash(payment([cash(1000)], status))).toBe(false);
  });
  it("zero cash: no", () => expect(hasCompletedCash(payment([cash(0), card(500)]))).toBe(false));
});

describe("saleDrawerDecision", () => {
  it("opens for cash on a drawer-capable printer", () =>
    expect(saleDrawerDecision(payment([cash(1000)]), terminal, epson)).toEqual({ open: true }));
  it("explains every reason it does not open", () => {
    expect(saleDrawerDecision(payment([card(1000)]), terminal, epson)).toEqual({
      open: false,
      skipped: "no_cash",
    });
    expect(
      saleDrawerDecision(payment([cash(1)]), { ...terminal, autoDrawer: false }, epson),
    ).toMatchObject({
      skipped: "auto_off",
    });
    expect(
      saleDrawerDecision(payment([cash(1)]), { ...terminal, drawerConnection: "none" }, epson),
    ).toMatchObject({ skipped: "no_drawer" });
    expect(saleDrawerDecision(payment([cash(1)]), terminal, null)).toMatchObject({
      skipped: "no_printer",
    });
    expect(
      saleDrawerDecision(payment([cash(1)]), terminal, connectionCapabilities("browser")),
    ).toMatchObject({ skipped: "unsupported" });
    // SII's app opens the drawer only while printing: without the automatic receipt it cannot.
    expect(
      saleDrawerDecision(
        payment([cash(1)]),
        { ...terminal, autoPrint: false },
        connectionCapabilities("sii_agent"),
      ),
    ).toMatchObject({ skipped: "unsupported" });
    expect(
      saleDrawerDecision(payment([cash(1)]), terminal, connectionCapabilities("sii_agent")),
    ).toEqual({ open: true });
    // Star CloudPRNT has no drawer channel choice: pin 5 is not reachable.
    expect(
      saleDrawerDecision(
        payment([cash(1)]),
        { ...terminal, drawerPin: "pin5" },
        connectionCapabilities("star_cloudprnt"),
      ),
    ).toMatchObject({ skipped: "unsupported" });
  });
});
