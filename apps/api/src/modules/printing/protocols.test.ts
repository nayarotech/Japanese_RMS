import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { epsonDrawerBody, epsonPrintRequest, starJobHeaders, starPng } from "./protocols.js";

const image = {
  id: "00000000-0000-7000-8000-000000000001",
  kind: "image" as const,
  widthDots: 16,
  heightDots: 2,
  raster: Buffer.from([0xff, 0x00, 0x00, 0x0f]),
};

describe("Epson ePOS-Print XML", () => {
  it("maps pin 2 / pin 5 to drawer_1 / drawer_2 and prints nothing for a drawer job", () => {
    expect(epsonDrawerBody("pin2")).toContain('<pulse drawer="drawer_1" time="pulse_100"/>');
    expect(epsonDrawerBody("pin5")).toContain('<pulse drawer="drawer_2" time="pulse_100"/>');
    const xml = epsonPrintRequest({ id: image.id, kind: "drawer", pin: "pin2" });
    expect(xml).toContain(`<printjobid>${image.id}</printjobid>`);
    expect(xml).not.toMatch(/<image|<cut|<feed/);
  });
  it("a receipt never contains a pulse", () => {
    const xml = epsonPrintRequest(image);
    expect(xml).toContain('<image width="16" height="2" color="color_1" mode="mono">');
    expect(xml).toContain('<cut type="feed"/>');
    expect(xml).not.toContain("<pulse");
  });
});

describe("Star CloudPRNT", () => {
  it("drawer jobs open before printing and do not cut; receipts explicitly never open", () => {
    expect(starJobHeaders({ id: image.id, kind: "drawer", pin: "pin2" })).toEqual({
      "X-Star-CashDrawer": "start",
      "X-Star-Cut": "none",
    });
    expect(starJobHeaders(image)).toEqual({ "X-Star-CashDrawer": "none" });
  });
  it("renders the receipt raster as a black/white PNG of the same size", async () => {
    const png = await starPng(image);
    const meta = await sharp(png).metadata();
    expect([meta.width, meta.height]).toEqual([16, 2]);
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    const dot = (x: number, y: number) => data[(y * info.width + x) * info.channels];
    expect(dot(0, 0)).toBe(0); // 0xff: first 8 dots black
    expect(dot(8, 0)).toBe(255); // 0x00: next 8 white
    expect(dot(15, 1)).toBe(0); // 0x0f: last 4 dots of row 2 black
    expect(dot(8, 1)).toBe(255);
  });
  it("a drawer job is a single white row", async () => {
    const meta = await sharp(
      await starPng({ id: image.id, kind: "drawer", pin: "pin2" }),
    ).metadata();
    expect([meta.width, meta.height]).toEqual([8, 1]);
  });
});
