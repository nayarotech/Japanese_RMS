"use client";
/**
 * Shown after a cash payment on a registered terminal (the table checkout and the online order panel): the cash
 * drawer and the automatic receipt, as far as the printer allows (cloud / USB-serial: automatic; maker app: one tap).
 * States are shown as the device reported them: "sent" is never shown as "opened" or "printed", and even a
 * device's acknowledgment is never shown as proof that the drawer physically opened.
 * A connection this browser cannot drive (e.g. RawBT on an iPad) is not attempted: staff are told to open the drawer
 * by hand.
 */
import type {
  DrawerOperationDto,
  PaymentHardwareDto,
  ReceiptDto,
} from "@restaurant-platform/contracts";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Banner, Button } from "../../components/ui";
import { staffApi } from "../../lib/api";
import { adapterFor } from "./adapters";
import { troubleKey, useCurrentTerminal, useHardwareEnv } from "./browser";
import { DrawerControl } from "./DrawerControl";
import { type SaleProgress, runSaleHardware } from "./flows";
import { connectionSupport, detectPlatform } from "./platform";
import { modelOfPrinter } from "./adapters";

const BAD: readonly string[] = ["failed", "unknown"];
const tone = (s: string) => (BAD.includes(s) ? "error" : s === "confirmed" ? "ok" : "info");

export function SaleHardwarePanel({
  hardware,
  receiptId,
  callbackPath,
}: {
  hardware: PaymentHardwareDto | undefined;
  /** null: no receipt was issued (online orders): drawer only. */
  receiptId: string | null;
  /** Where a maker's app returns (default: the receipt). */
  callbackPath?: string;
}) {
  const t = useTranslations();
  const env = useHardwareEnv();
  const { current } = useCurrentTerminal();
  const [progress, setProgress] = useState<SaleProgress | null>(null);
  const [needsTap, setNeedsTap] = useState(false);
  const [running, setRunning] = useState(false);
  const started = useRef(false);
  const [receipt, setReceipt] = useState<ReceiptDto | null>(null);

  useEffect(() => {
    if (!hardware || !receiptId) return;
    staffApi
      .get<ReceiptDto>(`/receipts/${receiptId}`)
      .then(setReceipt)
      .catch(() => setReceipt(null));
  }, [hardware, receiptId]);

  const printer = current?.printer ?? null;
  const adapter = current ? adapterFor(env, printer) : null;
  const support = connectionSupport(
    printer ? modelOfPrinter(printer)?.connection : undefined,
    detectPlatform(),
  );
  const ready = receiptId === null || receipt !== null;
  const back = callbackPath ?? (receiptId ? `/receipts/${receiptId}` : "/");

  async function run() {
    if (!hardware || !ready || !current || !support.ok || started.current) return;
    started.current = true;
    setRunning(true);
    setNeedsTap(false);
    try {
      await runSaleHardware(env, {
        hardware,
        receipt,
        printer,
        callbackPath: back,
        onProgress: setProgress,
      });
    } finally {
      setRunning(false);
    }
  }

  useEffect(() => {
    if (!hardware || !ready || !current || !adapter || !support.ok || started.current) return;
    const nothingToDo =
      (!hardware.autoPrint || !receiptId) &&
      (!hardware.drawer || hardware.drawer.channel === "cloud");
    // A maker's app can only be opened from a tap; everything else runs by itself.
    if (adapter.channel === "device_app" && !nothingToDo) setNeedsTap(true);
    else if (adapter.channel === "dialog" && !hardware.drawer) return;
    else void run();
    // `run` reads the latest state; started.current guards against running twice.
  }, [hardware, ready, current, adapter?.channel, support.ok]);

  if (!hardware) return null;

  const drawer =
    progress?.drawer ??
    (hardware.drawer
      ? {
          state: hardware.drawer.state,
          error: hardware.drawer.error,
          operationId: hardware.drawer.id,
        }
      : null);
  const receiptState = progress?.receipt ?? null;
  const drawerBad = drawer && BAD.includes(drawer.state);
  const recoveryOf: DrawerOperationDto | null =
    drawerBad && hardware.drawer ? { ...hardware.drawer, state: drawer.state } : null;

  return (
    <div className="mt-4 space-y-2" data-testid="sale-hardware">
      {!support.ok && support.reason && current && (
        <Banner tone="error">
          {t(`hardware.platform.${support.reason}`)} {t("hardware.openByHand")}
        </Banner>
      )}
      {hardware.drawerSkipped && hardware.drawerSkipped !== "no_cash" && (
        <Banner tone={hardware.drawerSkipped === "error" ? "error" : "info"}>
          {t(`hardware.skipped.${hardware.drawerSkipped}`)}
        </Banner>
      )}
      {drawer && (
        <Banner tone={tone(drawer.state)}>
          {t(`hardware.drawerStates.${drawer.state}`)}
          {drawer.state === "confirmed" && (
            <span className="mt-1 block text-[13px] font-normal">{t("hardware.checkByEye")}</span>
          )}
          {drawerBad && (
            <span className="mt-1 block text-[13px] font-normal">
              {t(troubleKey(drawer.error))}
            </span>
          )}
        </Banner>
      )}
      {receiptState && (
        <Banner tone={tone(receiptState.state)}>
          {t(`hardware.receiptStates.${receiptState.state}`)}
          {BAD.includes(receiptState.state) && (
            <span className="mt-1 block text-[13px] font-normal">
              {t(troubleKey(receiptState.error))}
            </span>
          )}
        </Banner>
      )}
      {needsTap && (
        <>
          <Button
            variant="brand"
            className="h-14 w-full text-[16px]"
            disabled={running}
            onClick={() => void run()}
          >
            {hardware.autoPrint ? t("hardware.tapToRun") : t("hardware.tapToRunDrawer")}
          </Button>
          <p className="text-[12px] text-muted">{t("hardware.tapHelp")}</p>
        </>
      )}
      {(drawerBad || (receiptState && BAD.includes(receiptState.state))) && (
        <>
          <p className="text-[12px] text-muted">{t("hardware.paymentSafe")}</p>
          <div className="flex flex-wrap gap-2">
            {receiptId && (
              <Link
                href={`/receipts/${receiptId}`}
                className="flex h-11 items-center rounded-[12px] border border-line bg-white px-4 font-semibold"
              >
                {t("hardware.retryPrint")}
              </Link>
            )}
            {recoveryOf && current && (
              <DrawerControl
                terminal={current}
                recoveryOf={recoveryOf}
                label={t("hardware.recoverDrawer")}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
