import { describe, expect, it } from "vitest";
import {
  drawerBytes,
  drawerPulse,
  isStatusByte,
  parseStatus,
  raster,
  receiptBytes,
} from "./escpos";

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(" ");
const job = { widthDots: 16, heightDots: 2, raster: Uint8Array.of(0xff, 0x00, 0x0f, 0xf0) };

describe("ESC/POS builders", () => {
  it("drawer pulse: ESC p with pin 2 (m=0) or pin 5 (m=1), 100 ms on / 500 ms off", () => {
    expect(hex(drawerPulse("pin2"))).toBe("1b 70 00 32 fa");
    expect(hex(drawerPulse("pin5"))).toBe("1b 70 01 32 fa");
    expect(hex(drawerBytes("pin2"))).toBe("1b 40 1b 70 00 32 fa");
  });

  it("raster: GS v 0 with width in bytes and height in rows, then the rows", () => {
    expect(hex(raster(job))).toBe("1d 76 30 00 02 00 02 00 ff 00 0f f0");
  });

  it("splits tall images into 128-row blocks", () => {
    const tall = { widthDots: 8, heightDots: 300, raster: new Uint8Array(300) };
    const bytes = raster(tall);
    const headers = [...bytes.keys()].filter(
      (i) => bytes[i] === 0x1d && bytes[i + 1] === 0x76 && bytes[i + 2] === 0x30,
    );
    expect(headers).toHaveLength(3);
    expect(bytes.length).toBe(3 * 8 + 300);
  });

  it("rejects a raster whose size does not match", () => {
    expect(() => raster({ widthDots: 16, heightDots: 3, raster: new Uint8Array(4) })).toThrow();
    expect(() => raster({ widthDots: 12, heightDots: 1, raster: new Uint8Array(2) })).toThrow();
  });

  it("a receipt opens the drawer first only when asked; otherwise no ESC p at all", () => {
    const withDrawer = hex(receiptBytes(job, { drawer: "pin2" }));
    expect(withDrawer.startsWith("1b 40 1b 70 00 32 fa 1d 76 30")).toBe(true);
    expect(withDrawer.endsWith("1b 64 04 1d 56 42 00")).toBe(true);
    expect(hex(receiptBytes(job))).not.toContain("1b 70");
  });
});

describe("real-time status", () => {
  it("validates reply bytes", () => {
    expect(isStatusByte(0x16)).toBe(true);
    expect(isStatusByte(0x12)).toBe(true);
    expect(isStatusByte(0x00)).toBe(false);
    expect(isStatusByte(0xff)).toBe(false);
  });
  it("reads offline, cover open and paper end / near end", () => {
    expect(parseStatus(0x16, 0x12, 0x12)).toEqual({
      offline: false,
      coverOpen: false,
      paper: "ok",
    });
    expect(parseStatus(0x1e, 0x16, 0x72)).toEqual({ offline: true, coverOpen: true, paper: "out" });
    expect(parseStatus(0x16, 0x12, 0x1e).paper).toBe("near_end");
  });
});
