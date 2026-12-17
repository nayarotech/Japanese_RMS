/**
 * POS hardware in a real browser (no physical device; the print dialog is the only channel that can run here):
 * the owner registers this browser as a register in 設定 → ハードウェア設定 and it stays registered after a reload →
 * a drawer cannot be set for a printer that has none (print dialog) → a paid receipt appears in レシート履歴 as 未印刷 →
 * the first print is the original, the next is レシート再印刷 marked 【再印刷】, recorded and audited, with no new payment
 * and no drawer operation → a manager sees the settings read-only and cannot register a device.
 */
import { type Page, expect, test } from "@playwright/test";
import { RMS_URL } from "./env";
import {
  type Operator,
  activateNew,
  fillWizard,
  inviteStaff,
  resetRateLimits,
  rmsApi,
  rmsLogin,
  setupOperatorInBrowser,
  signIn,
  sql,
  uniqueName,
} from "./support";

test.describe.configure({ mode: "serial" });

const OWNER_PASSWORD = "e2e-owner-password-123";
const STAFF_PASSWORD = "e2e-staff-password-123";
const IPAD_LANDSCAPE = { width: 1024, height: 768 };
let op: Operator;
let ownerEmail: string;
let managerEmail: string;
let tenantId: string;

async function paidReceipt(page: Page): Promise<string> {
  const table = await rmsApi(page, "POST", "/tables", { name: uniqueName("T"), capacity: 2 });
  expect(table.status, JSON.stringify(table.body)).toBe(201);
  const menu = await rmsApi(page, "GET", "/menu");
  const taxRates = menu.body["taxRates"] as { id: string; rateBp: number }[];
  let categoryId = (menu.body["categories"] as { id: string }[])[0]?.id;
  if (!categoryId) {
    const cat = await rmsApi(page, "POST", "/menu/categories", { nameJa: "お食事" });
    categoryId = cat.body["id"] as string;
  }
  const item = await rmsApi(page, "POST", "/menu/items", {
    categoryId,
    priceYen: 1100,
    taxRateId: taxRates.find((r) => r.rateBp === 1000)?.id,
    nameJa: "日替わり定食",
  });
  expect(item.status, JSON.stringify(item.body)).toBe(201);
  const session = await rmsApi(page, "POST", `/tables/${table.body["id"] as string}/sessions`, {
    guestCount: 1,
  });
  const sessionId = (session.body["session"] as { id: string }).id;
  const order = await rmsApi(page, "POST", `/sessions/${sessionId}/orders`, {
    items: [{ menuItemId: item.body["id"] as string, quantity: 1 }],
  });
  expect(order.status, JSON.stringify(order.body)).toBe(201);
  const bill = await rmsApi(page, "GET", `/sessions/${sessionId}/bill`);
  const paid = await rmsApi(page, "POST", `/sessions/${sessionId}/checkout/cash`, {
    amountReceivedYen: 5000,
    expectedTotalYen: bill.body["totalYen"] as number,
  });
  expect(paid.status, JSON.stringify(paid.body)).toBe(201);
  return paid.body["receiptId"] as string;
}

test.beforeAll(async ({ browser }) => {
  await resetRateLimits();
  const page = await browser.newPage();
  op = await setupOperatorInBrowser(page, "operations_admin");
  await signIn(page, op);
  const name = uniqueName("E2Eレジ店");
  ownerEmail = `owner-${name.slice(-6)}@hw-e2e.example.test`;
  await fillWizard(page, { name, ownerEmail, plan: "standard" });
  await page.getByRole("button", { name: "作成する" }).click();
  const link = await page.getByTestId("one-time-secret").getByRole("textbox").inputValue();
  await page.getByRole("link", { name: "店舗詳細を開く" }).click();
  await expect(page.getByTestId("restaurant-name")).toBeVisible();
  tenantId = page.url().split("/restaurants/")[1]?.split("?")[0] ?? "";
  await activateNew(page, link, OWNER_PASSWORD);
  await rmsLogin(page, ownerEmail, OWNER_PASSWORD);
  await expect(page).toHaveURL(/\/tables/);
  await page.goto(`${RMS_URL}/admin/staff`);
  managerEmail = `manager-${tenantId.slice(0, 6)}@hw-e2e.example.test`;
  const invite = await inviteStaff(page, managerEmail, "店長 一郎", "マネージャー");
  const p = await browser.newPage();
  await activateNew(p, invite, STAFF_PASSWORD);
  await p.close();
  await page.close();
});
test.beforeEach(async () => {
  await resetRateLimits();
});

test("the owner registers this device as a register; it stays registered; no drawer without a capable printer", async ({
  browser,
}) => {
  const page = await browser.newPage({ viewport: IPAD_LANDSCAPE });
  await rmsLogin(page, ownerEmail, OWNER_PASSWORD);
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  await page.goto(`${RMS_URL}/admin/settings#hardware`);
  const section = page.locator("section#hardware");
  await expect(section.getByRole("heading", { name: "ハードウェア設定" })).toBeVisible();
  await section.getByLabel("端末名").fill("レジ1");
  await section.getByRole("button", { name: "この端末をレジとして登録" }).click();
  await expect(section.getByText("「レジ1」として登録済み")).toBeVisible();

  await page.reload();
  await expect(page.locator("section#hardware").getByText("「レジ1」として登録済み")).toBeVisible();
  // The print dialog (no printer) cannot open a drawer: the option is disabled.
  const drawer = page.locator("section#hardware").getByLabel("キャッシュドロアの接続");
  await expect(drawer.locator("option[value=printer]")).toBeDisabled();
  await expect(
    page.locator("section#hardware").getByText("キャッシュドロアは使えません"),
  ).toBeVisible();

  const rows = await sql<{ name: string; secret_hash: string }>(
    "SELECT name, encode(secret_hash, 'hex') AS secret_hash FROM app.pos_terminals WHERE tenant_id = $1",
    [tenantId],
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]?.name).toBe("レジ1");
  // Only a hash is stored; the secret lives on the device.
  expect(rows[0]?.secret_hash).toMatch(/^[0-9a-f]{64}$/);
  const stored = await page.evaluate(() => localStorage.getItem("rp.posTerminal.v1") ?? "");
  expect(stored).not.toContain(rows[0]?.secret_hash ?? "x");
  await page.close();
});

test("history lists the receipt; the original then a marked reprint; no payment and no drawer added", async ({
  browser,
}) => {
  const page = await browser.newPage({ viewport: IPAD_LANDSCAPE });
  await rmsLogin(page, ownerEmail, OWNER_PASSWORD);
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  const receiptId = await paidReceipt(page);
  const paymentsBefore = await sql("SELECT id FROM app.payments WHERE tenant_id = $1", [tenantId]);

  await page.goto(`${RMS_URL}/sales`);
  await page.getByRole("link", { name: "レシート履歴" }).click();
  await expect(page).toHaveURL(/\/sales\/receipts/);
  const row = page.getByRole("link").filter({ hasText: "未印刷" }).first();
  await expect(row).toBeVisible();
  await row.click();
  await expect(page).toHaveURL(new RegExp(`/receipts/${receiptId}`));

  // Print dialog: stub it so the headless browser never waits.
  await page.evaluate(() => {
    window.print = () => undefined;
  });
  await page.getByRole("button", { name: "印刷", exact: true }).click();
  await expect(page.getByRole("button", { name: "レシート再印刷" })).toBeVisible();
  await expect(page.getByText("【再印刷】")).toBeVisible();
  // A second tap right away is the same print still in flight: refused, no reprint recorded.
  await page.getByRole("button", { name: "レシート再印刷" }).click();
  await expect(page.getByText("このレシートは印刷中です。")).toBeVisible();
  // A deliberate reprint a few seconds later (past the double-tap guard) is printed and numbered.
  await page.waitForTimeout(3_200);
  await page.getByRole("button", { name: "レシート再印刷" }).click();
  await page.getByText("印刷履歴").click();
  await expect(page.getByRole("listitem").filter({ hasText: "再印刷 1" })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "原本" })).toBeVisible();

  const prints = await sql<{ kind: string; copy_no: number; channel: string }>(
    "SELECT kind, copy_no, channel FROM app.receipt_prints WHERE receipt_id = $1 ORDER BY copy_no",
    [receiptId],
  );
  expect(prints).toEqual([
    { kind: "original", copy_no: 0, channel: "dialog" },
    { kind: "reprint", copy_no: 1, channel: "dialog" },
  ]);
  const audits = await sql<{ action: string }>(
    "SELECT action FROM app.audit_events WHERE tenant_id = $1 AND action LIKE 'receipt.%' ORDER BY created_at",
    [tenantId],
  );
  expect(audits.map((a) => a.action)).toEqual(["receipt.printed", "receipt.reprinted"]);
  expect(await sql("SELECT id FROM app.payments WHERE tenant_id = $1", [tenantId])).toHaveLength(
    paymentsBefore.length,
  );
  expect(
    await sql("SELECT id FROM app.drawer_operations WHERE tenant_id = $1", [tenantId]),
  ).toHaveLength(0);

  await page.goto(`${RMS_URL}/sales/receipts`);
  await expect(page.getByText("印刷 2回").first()).toBeVisible();
  await page.close();
});

test("a manager sees the hardware settings read-only and cannot register a device", async ({
  browser,
}) => {
  const page = await browser.newPage({ viewport: IPAD_LANDSCAPE });
  await rmsLogin(page, managerEmail, STAFF_PASSWORD);
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  await page.goto(`${RMS_URL}/admin/settings#hardware`);
  const section = page.locator("section#hardware");
  await expect(section.getByText("設定の変更はオーナーのみできます。")).toBeVisible();
  await expect(
    section.getByText("この端末はレジとして登録されていません。オーナーに登録を依頼してください。"),
  ).toBeVisible();
  await expect(section.getByRole("button", { name: "この端末をレジとして登録" })).toHaveCount(0);
  const refused = await rmsApi(page, "POST", "/terminals", { name: "勝手なレジ" });
  expect(refused.status).toBe(403);
  await page.close();
});
