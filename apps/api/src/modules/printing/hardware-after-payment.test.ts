/**
 * The step after a committed payment never throws and never hides a failure: when the hardware step itself fails
 * (database blip, lost connection), the register is told its drawer was NOT handled (`drawerSkipped: "error"`), so
 * staff open it by hand. Without a terminal key nothing is attempted.
 */
import { describe, expect, it } from "vitest";
import type { Db } from "../../infrastructure/database/db.js";
import type { StaffContext } from "../../shared/types/access-context.js";
import { hardwareAfterPayment } from "./hardware.js";

const failingDb = {
  transaction: () => ({ execute: () => Promise.reject(new Error("connection lost")) }),
} as unknown as Db;
const ctx = { tenantId: "t", locationId: "l", userId: "u" } as unknown as StaffContext;
const TERMINAL = "0193f5a2-7b1c-7d2e-9f00-1234567890ab";
const KEY = `${TERMINAL}.abcdefghijklmnopqrstuvwxyz012345`;

describe("hardwareAfterPayment failure", () => {
  it("reports `error` for the terminal (the payment is not affected) and logs it", async () => {
    const logged: unknown[] = [];
    const plan = await hardwareAfterPayment(failingDb, ctx, KEY, "p", (e) => logged.push(e));
    expect(plan).toEqual({
      terminalId: TERMINAL,
      drawer: null,
      drawerSkipped: "error",
      autoPrint: false,
    });
    expect(logged).toHaveLength(1);
  });

  it("does nothing without a terminal key, and nothing for a malformed one", async () => {
    expect(await hardwareAfterPayment(failingDb, ctx, undefined, "p")).toBeUndefined();
    expect(await hardwareAfterPayment(failingDb, ctx, "garbage", "p")).toBeUndefined();
  });
});
