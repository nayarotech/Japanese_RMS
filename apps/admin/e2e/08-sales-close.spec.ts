/**
 * Phase 3B.1, navigation and the business-day close in a real browser:
 * iPad landscape: the sidebar fits without scrolling, the account block is visible, 管理 opens the first permitted tab
 * -> role-aware navigation (waiter: no sales; cashier: view only, refused by the API) -> the owner sets a default
 * opening float in Settings, confirms it on 売上・締め, is blocked by an unpaid table, settles it, counts the cash
 * (short by ¥100, reason required) and closes -> nothing can be added to the closed day -> English labels ->
 * a manager cannot reopen; the owner reopens with password + reason (a wrong password is refused) -> the manager
 * closes again with no difference; the first close record is unchanged.
 */
import { type Browser, type Page, expect, test } from "@playwright/test";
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
let tenantId: string;
const staff = {
  manager: { email: "", name: "店長 一郎", role: "マネージャー" },
  cashier: { email: "", name: "レジ 花子", role: "レジ担当" },
  waiter: { email: "", name: "ホール 次郎", role: "ホール担当" },
};

/** A table with one ¥1,100 item ordered; returns the session id (unpaid). */
async function openTableWithOrder(page: Page, tableName: string): Promise<string> {
  const table = await rmsApi(page, "POST", "/tables", { name: tableName, capacity: 2 });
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
    nameJa: `定食 ${tableName}`,
  });
  expect(item.status, JSON.stringify(item.body)).toBe(201);
  const session = await rmsApi(page, "POST", `/tables/${table.body["id"] as string}/sessions`, {
    guestCount: 1,
  });
  expect(session.status, JSON.stringify(session.body)).toBe(201);
  const sessionId = (session.body["session"] as { id: string }).id;
  const order = await rmsApi(page, "POST", `/sessions/${sessionId}/orders`, {
    items: [{ menuItemId: item.body["id"] as string, quantity: 1 }],
  });
  expect(order.status, JSON.stringify(order.body)).toBe(201);
  return sessionId;
}

async function settle(page: Page, sessionId: string): Promise<number> {
  const bill = await rmsApi(page, "GET", `/sessions/${sessionId}/bill`);
  const total = bill.body["totalYen"] as number;
  const paid = await rmsApi(page, "POST", `/sessions/${sessionId}/checkout/cash`, {
    amountReceivedYen: 5000,
    expectedTotalYen: total,
  });
  expect(paid.status, JSON.stringify(paid.body)).toBe(201);
  return total;
}

async function login(browser: Browser, email: string, password: string): Promise<Page> {
  const page = await browser.newPage({ viewport: IPAD_LANDSCAPE });
  await rmsLogin(page, email, password);
  return page;
}

const sidebar = (page: Page) => page.getByRole("navigation", { name: "メインメニュー" });
const yen = (n: number) => `￥${n.toLocaleString("ja-JP")}`;

test.beforeAll(async ({ browser }) => {
  await resetRateLimits();
  const page = await browser.newPage();
  op = await setupOperatorInBrowser(page, "operations_admin");
  await signIn(page, op);
  const name = uniqueName("E2E締め店");
  ownerEmail = `owner-${name.slice(-6)}@close-e2e.example.test`;
  await fillWizard(page, { name, ownerEmail, plan: "standard" });
  await page.getByRole("button", { name: "作成する" }).click();
  const link = await page.getByTestId("one-time-secret").getByRole("textbox").inputValue();
  await page.getByRole("link", { name: "店舗詳細を開く" }).click();
  await expect(page.getByTestId("restaurant-name")).toBeVisible();
  tenantId = page.url().split("/restaurants/")[1]?.split("?")[0] ?? "";
  await activateNew(page, link, OWNER_PASSWORD);

  // The owner invites a manager, a cashier and a waiter (staff screen is a tab under 管理).
  await rmsLogin(page, ownerEmail, OWNER_PASSWORD);
  await expect(page).toHaveURL(/\/tables/);
  await page.goto(`${RMS_URL}/admin/staff`);
  const links: Record<string, string> = {};
  for (const [key, s] of Object.entries(staff)) {
    s.email = `${key}-${tenantId.slice(0, 6)}@close-e2e.example.test`;
    links[key] = await inviteStaff(page, s.email, s.name, s.role);
  }
  for (const key of Object.keys(staff)) {
    const p = await browser.newPage();
    await activateNew(p, links[key] ?? "", STAFF_PASSWORD);
    await p.close();
  }
  await page.close();
});
test.beforeEach(async () => {
  await resetRateLimits();
});

// ---------------------------------------------------------------- navigation

test("iPad landscape: the whole sidebar fits, with the account block, and 管理 opens the first tab", async ({
  browser,
}) => {
  const page = await login(browser, ownerEmail, OWNER_PASSWORD);
  await expect(page).toHaveURL(/\/tables/);
  const nav = sidebar(page);
  for (const label of ["テーブル", "キッチン", "フロア", "オンライン注文", "売上・締め", "管理"])
    await expect(nav.getByRole("link", { name: label, exact: true })).toBeInViewport();
  // No setup screen is a sidebar entry of its own any more.
  for (const label of ["メニュー", "スタッフ", "設定", "店舗ページ"])
    await expect(nav.getByRole("link", { name: label, exact: true })).toHaveCount(0);
  await expect(nav.getByTestId("current-branch")).toHaveText("本店");
  await expect(nav.getByTestId("current-user")).toBeVisible();
  await expect(nav.getByTestId("current-role")).toHaveText("オーナー");
  await expect(nav.getByRole("button", { name: "ログアウト" })).toBeInViewport();
  const overflow = await nav.evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.screenshot({ path: test.info().outputPath("ipad-tables.png") });

  await nav.getByRole("link", { name: "管理", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/menu$/);
  await expect(nav.getByRole("link", { name: "管理", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  const tabs = page.getByRole("navigation", { name: "管理メニュー" });
  for (const label of [
    "メニュー",
    "メニュー・時間帯",
    "店舗ページ",
    "テーブルQR",
    "スタッフ",
    "設定",
  ])
    await expect(tabs.getByRole("link", { name: label, exact: true })).toBeVisible();
  // Deep links still work and keep 管理 active.
  await page.goto(`${RMS_URL}/admin/settings`);
  await expect(page.getByRole("heading", { name: "設定", exact: true })).toBeVisible();
  await expect(tabs.getByRole("link", { name: "設定", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.close();
});

test("a waiter has no sales screen; a cashier views sales but cannot close (page and API)", async ({
  browser,
}) => {
  const waiter = await login(browser, staff.waiter.email, STAFF_PASSWORD);
  await expect(waiter).toHaveURL(/\/floor/);
  await expect(sidebar(waiter).getByRole("link", { name: "売上・締め" })).toHaveCount(0);
  await expect(sidebar(waiter).getByRole("link", { name: "管理" })).toHaveCount(0);
  await waiter.goto(`${RMS_URL}/sales`);
  await expect(waiter.getByText("この操作を行う権限がありません。")).toBeVisible();
  expect((await rmsApi(waiter, "GET", "/sales/daily")).status).toBe(403);
  await waiter.close();

  const cashier = await login(browser, staff.cashier.email, STAFF_PASSWORD);
  await expect(cashier).toHaveURL(/\/tables/);
  await expect(sidebar(cashier).getByRole("link", { name: "管理" })).toHaveCount(0);
  await sidebar(cashier).getByRole("link", { name: "売上・締め" }).click();
  await expect(cashier.getByRole("heading", { name: /売上・締め/ })).toBeVisible();
  await expect(
    cashier.getByText("閲覧のみです。締め処理は店長またはオーナーが行います。"),
  ).toBeVisible();
  await expect(cashier.getByRole("button", { name: "締め処理を始める" })).toHaveCount(0);
  await expect(cashier.getByRole("button", { name: "この金額で確認" })).toHaveCount(0);
  const day = (await rmsApi(cashier, "GET", "/sales/daily")).body["businessDate"] as string;
  expect(
    (
      await rmsApi(cashier, "PUT", `/business-days/${day}/opening-float`, {
        amountYen: 1,
        replacesId: null,
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await rmsApi(cashier, "POST", `/business-days/${day}/close`, {
        countedCashYen: 0,
        expectedCashYen: 0,
      })
    ).status,
  ).toBe(403);
  await cashier.close();
});

// ---------------------------------------------------------------- closing

test("the owner confirms the float, is blocked by an unpaid table, then closes short by ¥100", async ({
  browser,
}) => {
  const page = await login(browser, ownerEmail, OWNER_PASSWORD);
  await expect(page).toHaveURL(/\/tables/);

  // Default opening float in Settings (owner only), prefilled on the sales screen.
  await page.goto(`${RMS_URL}/admin/settings`);
  const other = page.getByRole("region", { name: "その他", exact: true });
  await other.getByLabel("釣銭準備金の標準額").fill("30000");
  await other.getByRole("button", { name: "保存" }).click();
  await expect(other.getByText("保存しました。")).toBeVisible();

  const paidSession = await openTableWithOrder(page, "A-1");
  const firstSale = await settle(page, paidSession);
  const unpaidSession = await openTableWithOrder(page, "A-2");

  await sidebar(page).getByRole("link", { name: "売上・締め" }).click();
  await expect(page.getByTestId("day-status")).toHaveText("営業中");
  await expect(page.getByText(/速報（未確定）/)).toBeVisible();
  await expect(page.getByTestId("gross-sales")).toHaveText(yen(firstSale));
  await expect(page.getByTestId("outstanding-list")).toContainText("A-2");

  const float = page.getByRole("region", { name: "釣銭準備金" });
  await expect(float.getByLabel("金額")).toHaveValue("30000");
  await float.getByRole("button", { name: "この金額で確認" }).click();
  await expect(float.getByTestId("opening-float")).toHaveText(yen(30000));
  await expect(page.getByTestId("expected-cash")).toHaveText(yen(30000 + firstSale));
  await page.screenshot({ path: test.info().outputPath("ipad-sales-open.png") });

  // Blocked: the unpaid table is listed with a way to it.
  await page.getByRole("button", { name: "締め処理を始める" }).click();
  let dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("close-blocked")).toContainText("まだ締められません");
  await expect(dialog.getByRole("link", { name: "伝票を開く" })).toHaveAttribute(
    "href",
    `/pos/${unpaidSession}`,
  );
  await expect(dialog.getByRole("button", { name: "次へ" })).toBeDisabled();
  await dialog.getByRole("button", { name: "キャンセル" }).click();

  const secondSale = await settle(page, unpaidSession);
  const expected = 30000 + firstSale + secondSale;
  await page.getByRole("button", { name: "最新にする" }).click();
  await expect(page.getByTestId("outstanding-none")).toBeVisible();

  await page.getByRole("button", { name: "締め処理を始める" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "次へ" }).click();
  await expect(dialog.getByTestId("close-expected")).toHaveText(yen(expected));
  await dialog.getByLabel("数えた現金（実在高）").fill(String(expected - 100));
  await dialog.getByRole("button", { name: "次へ" }).click();
  await expect(dialog.getByTestId("discrepancy")).toContainText("不足");
  await expect(dialog.getByTestId("discrepancy")).toContainText(`−${yen(100)}`);
  await expect(dialog.getByRole("button", { name: "次へ" })).toBeDisabled(); // reason required
  await dialog.getByLabel(/過不足の理由/).fill("お釣りの渡し間違い");
  await dialog.getByRole("button", { name: "次へ" }).click();
  await page.screenshot({ path: test.info().outputPath("ipad-close-confirm.png") });
  await dialog.getByRole("button", { name: "締めを確定" }).click();
  await expect(dialog.getByTestId("close-done")).toContainText("締めが完了しました");
  await dialog.getByRole("button", { name: "閉じる" }).last().click(); // the footer button (the header × has the same name)

  await expect(page.getByTestId("day-status")).toHaveText("締め済み");
  await expect(page.getByTestId("counted-cash")).toHaveText(yen(expected - 100));
  await expect(page.getByTestId("discrepancy")).toContainText(`−${yen(100)}`);
  await expect(page.getByRole("button", { name: "営業日を再開" })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("ipad-sales-closed.png") });

  // Nothing can be added to the closed day.
  const table = await rmsApi(page, "POST", "/tables", { name: "A-3", capacity: 2 });
  const refused = await rmsApi(page, "POST", `/tables/${table.body["id"] as string}/sessions`, {
    guestCount: 1,
  });
  expect(refused.status).toBe(409);
  expect((refused.body["error"] as { code: string }).code).toBe("business_day_closed");

  const rows = await sql<{ n: string; counted: string; reason: string }>(
    `SELECT count(*) OVER () AS n, counted_cash_yen AS counted, discrepancy_reason AS reason
       FROM app.business_day_closes WHERE tenant_id = $1`,
    [tenantId],
  );
  expect(rows).toHaveLength(1);
  expect(Number(rows[0]?.counted)).toBe(expected - 100);
  expect(rows[0]?.reason).toBe("お釣りの渡し間違い");
  const audit = await sql(
    "SELECT 1 FROM app.audit_events WHERE tenant_id = $1 AND action = 'business_day.closed'",
    [tenantId],
  );
  expect(audit).toHaveLength(1);

  // English labels.
  await page.getByRole("button", { name: "EN" }).click();
  await expect(page.getByRole("heading", { name: /Sales & Close/ })).toBeVisible();
  await expect(page.getByTestId("day-status")).toHaveText("Closed");
  await expect(page.getByText("Close record")).toBeVisible();
  const navEn = page.getByRole("navigation", { name: "Main menu" });
  await expect(navEn.getByRole("link", { name: "Sales & Close", exact: true })).toBeVisible();
  await expect(navEn.getByRole("link", { name: "Manage", exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("ipad-sales-closed-en.png") });
  await page.getByRole("button", { name: "日本語" }).click();
  await expect(page.getByTestId("day-status")).toHaveText("締め済み");
  await page.close();
});

test("only the owner reopens (password + reason); the manager closes again and the first record stays", async ({
  browser,
}) => {
  const manager = await login(browser, staff.manager.email, STAFF_PASSWORD);
  await expect(manager).toHaveURL(/\/tables/);
  await sidebar(manager).getByRole("link", { name: "売上・締め" }).click();
  await expect(manager.getByTestId("day-status")).toHaveText("締め済み");
  await expect(manager.getByRole("button", { name: "営業日を再開" })).toHaveCount(0);
  const day = (await rmsApi(manager, "GET", "/sales/daily")).body["businessDate"] as string;
  expect(
    (
      await rmsApi(manager, "POST", `/business-days/${day}/reopen`, {
        closeNo: 1,
        reason: "manager",
        password: STAFF_PASSWORD,
      })
    ).status,
  ).toBe(403);

  const owner = await login(browser, ownerEmail, OWNER_PASSWORD);
  await expect(owner).toHaveURL(/\/tables/);
  await owner.goto(`${RMS_URL}/sales?date=${day}`);
  await owner.getByRole("button", { name: "営業日を再開" }).click();
  const dialog = owner.getByRole("dialog", { name: "営業日の再開" });
  await dialog.getByLabel("再開の理由").fill("会計の打ち間違いを訂正するため");
  await dialog.getByLabel(/あなたのパスワード/).fill("not-the-password");
  await dialog.getByRole("button", { name: "再開する" }).click();
  await expect(dialog.getByText("パスワードが正しくありません。")).toBeVisible();
  await dialog.getByLabel(/あなたのパスワード/).fill(OWNER_PASSWORD);
  await dialog.getByRole("button", { name: "再開する" }).click();
  await expect(owner.getByText("営業日を再開しました。")).toBeVisible();
  await expect(owner.getByTestId("day-status")).toHaveText("営業中");
  await expect(owner.getByTestId("close-history")).toContainText("1回目の締め");
  await expect(owner.getByTestId("close-history")).toContainText("会計の打ち間違いを訂正するため");
  await owner.screenshot({ path: test.info().outputPath("ipad-reopened.png"), fullPage: true });
  await owner.close();

  // The manager closes again, counting exactly the expected cash (no reason needed).
  await manager.reload();
  await expect(manager.getByTestId("day-status")).toHaveText("営業中");
  await manager.getByRole("button", { name: "締め処理を始める" }).click();
  const close = manager.getByRole("dialog");
  await close.getByRole("button", { name: "次へ" }).click();
  const expectedText = (await close.getByTestId("close-expected").textContent()) ?? "";
  await close.getByLabel("数えた現金（実在高）").fill(expectedText.replace(/[^0-9]/g, ""));
  await close.getByRole("button", { name: "次へ" }).click();
  await expect(close.getByTestId("discrepancy")).toContainText("過不足なし");
  await expect(close.getByLabel(/過不足の理由/)).toHaveCount(0);
  await close.getByRole("button", { name: "次へ" }).click();
  await close.getByRole("button", { name: "締めを確定" }).click();
  await expect(close.getByTestId("close-done")).toBeVisible();
  await close.getByRole("button", { name: "閉じる" }).last().click(); // the footer button (the header × has the same name)
  await expect(manager.getByTestId("day-status")).toHaveText("締め済み");
  await manager.close();

  const closes = await sql<{ close_no: number; discrepancy_yen: string; reason: string | null }>(
    `SELECT close_no, discrepancy_yen, discrepancy_reason AS reason FROM app.business_day_closes
      WHERE tenant_id = $1 ORDER BY close_no`,
    [tenantId],
  );
  expect(closes.map((c) => [c.close_no, Number(c.discrepancy_yen), c.reason])).toEqual([
    [1, -100, "お釣りの渡し間違い"],
    [2, 0, null],
  ]);
  const actions = await sql<{ action: string }>(
    `SELECT action FROM app.audit_events WHERE tenant_id = $1 AND action LIKE 'business_day.%'
      ORDER BY created_at`,
    [tenantId],
  );
  expect(actions.map((a) => a.action)).toEqual([
    "business_day.opening_float_confirmed",
    "business_day.closed",
    "business_day.reopen_denied",
    "business_day.reopened",
    "business_day.closed",
  ]);
});
