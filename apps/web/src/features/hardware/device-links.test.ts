import { beforeAll, describe, expect, it } from "vitest";
import { deviceDrawerLink, deviceLink, receiptEposXml } from "../receipt/device";
import { TINY_JOB } from "./mock";

beforeAll(() => {
  (globalThis as { window?: unknown }).window = {
    location: { origin: "https://pos.example", pathname: "/receipts/r1", href: "" },
  };
});

const cb = {
  path: "/receipts/00000000-0000-7000-8000-00000000000a",
  receiptPrintId: "00000000-0000-7000-8000-000000000001",
  drawerOperationId: "00000000-0000-7000-8000-0000000000d1",
};
const back = (url: string, name: string) =>
  decodeURIComponent(new RegExp(`[?&]${name}=([^&]+)`).exec(url)?.[1] ?? "");

describe("maker app links", () => {
  it("PassPRNT: drawer=ahead only for a claimed drawer; the callback carries the ids", () => {
    const sale = deviceLink("star_passprnt", TINY_JOB, 80, { callback: cb, drawer: "pin2" });
    expect(sale).toContain("&drawer=ahead");
    expect(back(sale, "back")).toBe(
      `https://pos.example${cb.path}?printed=star&rp=${cb.receiptPrintId}&dop=${cb.drawerOperationId}`,
    );
    const reprint = deviceLink("star_passprnt", TINY_JOB, 80, { callback: { path: cb.path } });
    expect(reprint).toContain("&drawer=off");
    expect(reprint).not.toContain("drawer=ahead");
  });

  it("SII: Drawer=yes / no", () => {
    expect(deviceLink("sii_agent", TINY_JOB, 58, { callback: cb, drawer: "pin2" })).toContain(
      "&Drawer=yes",
    );
    expect(deviceLink("sii_agent", TINY_JOB, 58, { callback: cb })).toContain("&Drawer=no");
    expect(deviceDrawerLink("sii_agent", "pin2", cb)).toBeNull();
  });

  it("TM Print Assistant: ePOS-Print <pulse> before the image only with a drawer", () => {
    expect(receiptEposXml(TINY_JOB, "pin5")).toMatch(
      /<pulse drawer="drawer_2" time="pulse_100"\/><text/,
    );
    expect(receiptEposXml(TINY_JOB)).not.toContain("<pulse");
    const only = decodeURIComponent(deviceDrawerLink("epson_tmassistant", "pin2", cb) ?? "");
    expect(only).toContain('<pulse drawer="drawer_1" time="pulse_100"/>');
    expect(only).not.toContain("<image");
  });

  it("RawBT: raw ESC/POS with ESC p only when asked", () => {
    const bytes = (url: string) =>
      Uint8Array.from(atob(/^intent:base64,([^#]+)#/.exec(url)?.[1] ?? ""), (c) => c.charCodeAt(0));
    const has = (b: Uint8Array) => b.some((x, i) => x === 0x1b && b[i + 1] === 0x70);
    expect(has(bytes(deviceLink("rawbt", TINY_JOB, 58, { drawer: "pin2", callback: cb })))).toBe(
      true,
    );
    expect(has(bytes(deviceLink("rawbt", TINY_JOB, 58, { callback: cb })))).toBe(false);
    expect(Array.from(bytes(deviceDrawerLink("rawbt", "pin5", cb) ?? ""))).toEqual([
      0x1b, 0x40, 0x1b, 0x70, 1, 50, 250,
    ]);
  });
});
