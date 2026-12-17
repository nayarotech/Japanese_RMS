import { describe, expect, it } from "vitest";
import { connectionSupport, detectPlatform } from "./platform";
import { deviceReturnReports } from "./device-return";

const UA = {
  ipad: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  win: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0",
  android:
    "Mozilla/5.0 (Linux; Android 14; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  iphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
};

describe("platform detection", () => {
  it("tells iPadOS (which claims to be a Mac) from a real Mac by its touch screen", () => {
    expect(detectPlatform({ userAgent: UA.ipad, maxTouchPoints: 5 }, true).kind).toBe("ios");
    expect(detectPlatform({ userAgent: UA.mac, maxTouchPoints: 0 }, true).kind).toBe("desktop");
    expect(detectPlatform({ userAgent: UA.iphone, maxTouchPoints: 5 }, true).kind).toBe("ios");
    expect(detectPlatform({ userAgent: UA.android, maxTouchPoints: 5 }, true).kind).toBe("android");
  });
  it("Web Serial needs the API AND a secure context", () => {
    expect(detectPlatform({ userAgent: UA.win, serial: {} }, true).serial).toBe(true);
    expect(detectPlatform({ userAgent: UA.win, serial: {} }, false).serial).toBe(false);
    expect(detectPlatform({ userAgent: UA.win }, true).serial).toBe(false);
  });
});

describe("unsupported terminal configurations are refused", () => {
  const ipad = detectPlatform({ userAgent: UA.ipad, maxTouchPoints: 5 }, true);
  const android = detectPlatform({ userAgent: UA.android, serial: {} }, true);
  const pc = detectPlatform({ userAgent: UA.win, serial: {} }, true);
  const firefoxPc = detectPlatform({ userAgent: UA.win }, true);
  it.each([
    ["epson_sdp", ipad, true],
    ["star_cloudprnt", firefoxPc, true],
    ["browser", ipad, true],
    ["star_passprnt", ipad, true],
    ["star_passprnt", pc, false],
    ["epson_tmassistant", android, true],
    ["sii_agent", pc, false],
    ["rawbt", android, true],
    ["rawbt", ipad, false],
    ["rawbt", pc, false],
    ["escpos_serial", pc, true],
    ["escpos_serial", firefoxPc, false],
    ["escpos_serial", ipad, false],
    ["escpos_serial", android, false],
  ] as const)("%s on %o → %s", (conn, env, ok) => {
    expect(connectionSupport(conn, env).ok).toBe(ok);
  });
});

describe("maker app results", () => {
  const ids = {
    receiptPrintId: "00000000-0000-7000-8000-000000000001",
    drawerOperationId: "00000000-0000-7000-8000-0000000000d1",
  };
  it("success is the app's acknowledgment for both", () => {
    expect(
      deviceReturnReports({ ok: true, message: null, ...ids }).map((r) => r.body.state),
    ).toEqual(["confirmed", "confirmed"]);
  });
  it("a failed print that carried the drawer leaves the drawer UNKNOWN (the pulse goes first)", () => {
    const r = deviceReturnReports({ ok: false, message: "Paper empty", ...ids });
    expect(r).toEqual([
      {
        path: `/receipt-prints/${ids.receiptPrintId}/report`,
        body: { state: "failed", error: "Paper empty" },
      },
      {
        path: `/drawer-operations/${ids.drawerOperationId}/report`,
        body: { state: "unknown", error: "Paper empty" },
      },
    ]);
  });
  it("a failed drawer-only call is failed; no ids, nothing reported", () => {
    expect(
      deviceReturnReports({
        ok: false,
        message: null,
        receiptPrintId: null,
        drawerOperationId: ids.drawerOperationId,
      }),
    ).toEqual([
      {
        path: `/drawer-operations/${ids.drawerOperationId}/report`,
        body: { state: "failed", error: "app_error" },
      },
    ]);
    expect(
      deviceReturnReports({
        ok: true,
        message: null,
        receiptPrintId: null,
        drawerOperationId: null,
      }),
    ).toEqual([]);
  });
});
