/**
 * ESC/POS command builders (Epson ESC/POS command reference; Citizen and Bixolon document the same commands for
 * their ESC/POS models). Only a fixed set of commands is ever built here, from typed parameters: nothing is passed
 * through from user input, so no arbitrary printer command can be sent.
 *
 * Receipts are printed as a 1-bit raster image (GS v 0), so Japanese text prints the same on every printer without
 * relying on its kanji fonts or code pages.
 */
import type { DrawerPin } from "@restaurant-platform/contracts";

export interface RasterJob {
  widthDots: number;
  heightDots: number;
  /** Packed 1-bit rows, MSB first, 1 = black. */
  raster: Uint8Array;
}

const concat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of parts) {
    out.set(b, at);
    at += b.length;
  }
  return out;
};

/** ESC @: initialise the printer (clears the print buffer and modes). */
export const INIT = Uint8Array.of(0x1b, 0x40);

/** Rows per GS v 0 block: keeps each command well inside small printer buffers. */
const BLOCK_ROWS = 128;

/** GS v 0 m xL xH yL yH d…: the raster in blocks of BLOCK_ROWS rows (normal density). */
export function raster(job: RasterJob): Uint8Array {
  const bytesPerRow = job.widthDots / 8;
  if (!Number.isInteger(bytesPerRow) || bytesPerRow < 1 || bytesPerRow > 255)
    throw new Error("raster width must be 8..2040 dots, a multiple of 8");
  if (job.raster.length !== bytesPerRow * job.heightDots)
    throw new Error("raster size does not match width × height");
  const parts: Uint8Array[] = [];
  for (let y = 0; y < job.heightDots; y += BLOCK_ROWS) {
    const rows = Math.min(BLOCK_ROWS, job.heightDots - y);
    parts.push(
      Uint8Array.of(0x1d, 0x76, 0x30, 0, bytesPerRow, 0, rows & 0xff, rows >> 8),
      job.raster.subarray(y * bytesPerRow, (y + rows) * bytesPerRow),
    );
  }
  return concat(parts);
}

/**
 * ESC p m t1 t2: drawer kick pulse. m = 0 → connector pin 2, m = 1 → pin 5; on time t1 × 2 ms, off time t2 × 2 ms.
 * 100 ms on / 500 ms off is within what common drawers (24 V solenoid) expect.
 */
export function drawerPulse(pin: DrawerPin): Uint8Array {
  return Uint8Array.of(0x1b, 0x70, pin === "pin5" ? 1 : 0, 50, 250);
}

/** ESC d n (feed n lines), then GS V 66 0 (feed to the cutter and partial cut). */
export const FEED_AND_CUT = Uint8Array.of(0x1b, 0x64, 4, 0x1d, 0x56, 0x42, 0);

/**
 * A full receipt: initialise, optionally open the drawer FIRST (so the cashier is not waiting on the paper), the
 * raster, feed and cut. `drawer` is only ever set by a claimed sale / manual drawer operation, never by a reprint.
 */
export function receiptBytes(job: RasterJob, opts: { drawer?: DrawerPin } = {}): Uint8Array {
  return concat([
    INIT,
    ...(opts.drawer ? [drawerPulse(opts.drawer)] : []),
    raster(job),
    FEED_AND_CUT,
  ]);
}

/** Drawer only: initialise and pulse (nothing printed, no paper fed). */
export function drawerBytes(pin: DrawerPin): Uint8Array {
  return concat([INIT, drawerPulse(pin)]);
}

// ---------------------------------------------------------------- real-time status (DLE EOT n)

/** DLE EOT 1: printer status. */
export const STATUS_PRINTER = Uint8Array.of(0x10, 0x04, 1);
/** DLE EOT 2: offline cause (cover open, paper feed button, paper end stop). */
export const STATUS_OFFLINE = Uint8Array.of(0x10, 0x04, 2);
/** DLE EOT 4: roll paper sensor. */
export const STATUS_PAPER = Uint8Array.of(0x10, 0x04, 4);

/** A valid DLE EOT reply has bit 1 set, bit 4 set and bits 0 and 7 clear. */
export function isStatusByte(b: number): boolean {
  return (b & 0x93) === 0x12;
}

export interface EscPosStatus {
  offline: boolean;
  coverOpen: boolean;
  paper: "ok" | "near_end" | "out";
}

/**
 * Interprets the replies to DLE EOT 1, 2 and 4. The drawer-kick connector bit (DLE EOT 1, bit 2) is deliberately not
 * reported as "drawer open": whether that pin is high when the drawer is open depends on the drawer model.
 */
export function parseStatus(printer: number, offline: number, paper: number): EscPosStatus {
  return {
    offline: (printer & 0x08) !== 0,
    coverOpen: (offline & 0x04) !== 0,
    paper: (paper & 0x60) !== 0 ? "out" : (paper & 0x0c) !== 0 ? "near_end" : "ok",
  };
}
