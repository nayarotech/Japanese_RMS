/**
 * Phase 3A, restaurant settings in a real browser:
 * FORRES provisions -> the owner activates and signs in -> 設定 -> restaurant info, branch contact, lunch + dinner and
 * overnight hours, a special closure, tax rates, receipt header/footer -> reload shows everything persisted ->
 * a cashier is refused (page and API) -> a stale save reports a conflict -> an earlier receipt is unchanged and a new
 * receipt uses the new display settings -> a second branch keeps its own settings -> phone-sized layout.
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
  uniqueName,
} from "./support";

test.describe.configure({ mode: "serial" });

const OWNER_PASSWORD = "e2e-owner-password-123";
let op: Operator;
let ownerEmail: string;
let tenantId: string;
let oldReceiptId: string;
const RESTAURANT = "和食処 さくら";

/** Branch-local (JST) date `days` from today, as the date input expects. */
const jstDate = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });

/** A table, one menu item and one cash sale, created through the real API from the owner's page. */
async function sellOne(page: Page, tableName: string): Promise<string> {
  const table = await rmsApi(page, "POST", "/tables", { name: tableName, capacity: 2 });
  expect(table.status).toBe(201);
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
  const sessionId = (session.body["session"] as { id: string }).id;
  const order = await rmsApi(page, "POST", `/sessions/${sessionId}/orders`, {
    items: [{ menuItemId: item.body["id"] as string, quantity: 1 }],
  });
  expect(order.status, JSON.stringify(order.body)).toBe(201);
  const bill = await rmsApi(page, "GET", `/sessions/${sessionId}/bill`);
  const paid = await rmsApi(page, "POST", `/sessions/${sessionId}/checkout/cash`, {
    amountReceivedYen: 2000,
    expectedTotalYen: bill.body["totalYen"] as number,
  });
  expect(paid.status, JSON.stringify(paid.body)).toBe(201);
  return paid.body["receiptId"] as string;
}

async function openSettings(page: Page, branch?: string) {
  await rmsLogin(page, ownerEmail, OWNER_PASSWORD, branch);
  await expect(page).toHaveURL(/\/tables/);
  await page.getByRole("link", { name: "管理", exact: true }).click();
  await page.getByRole("link", { name: "設定", exact: true }).click();
  await expect(page.getByRole("heading", { name: "設定", exact: true })).toBeVisible();
}

const section = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

test.beforeAll(async ({ browser }) => {
  await resetRateLimits();
  const page = await browser.newPage();
  op = await setupOperatorInBrowser(page, "operations_admin");
  await signIn(page, op);
  const name = uniqueName("E2E設定店");
  ownerEmail = `owner-${name.slice(-6)}@settings-e2e.example.test`;
  await fillWizard(page, { name, ownerEmail, plan: "standard" });
  await page.getByRole("button", { name: "作成する" }).click();
  const link = await page.getByTestId("one-time-secret").getByRole("textbox").inputValue();
  await page.getByRole("link", { name: "店舗詳細を開く" }).click();
  await expect(page.getByTestId("restaurant-name")).toBeVisible();
  tenantId = page.url().split("/restaurants/")[1]?.split("?")[0] ?? "";
  await activateNew(page, link, OWNER_PASSWORD);
  // A receipt issued BEFORE any settings change.
  await rmsLogin(page, ownerEmail, OWNER_PASSWORD);
  await expect(page).toHaveURL(/\/tables/);
  oldReceiptId = await sellOne(page, "T-1");
  await page.close();
});
test.beforeEach(async () => {
  await resetRateLimits();
});

test("the owner edits restaurant and branch information", async ({ page }) => {
  await openSettings(page);
  await expect(page.getByTestId("settings-branch")).toContainText("設定中の店舗: 本店");

  const restaurant = section(page, "店舗情報");
  await restaurant.getByLabel("店舗名").fill(RESTAURANT);
  await restaurant.getByLabel("法人名・屋号").fill("株式会社さくら");
  await restaurant.getByRole("button", { name: "保存" }).click();
  await expect(restaurant.getByText("保存しました。")).toBeVisible();
  await expect(restaurant).toContainText("FORRESが管理しています"); // plan is read-only

  const branch = section(page, "拠点情報");
  await branch.getByLabel("電話番号").fill("03-1234-5678");
  await branch.getByLabel("住所").fill("東京都渋谷区神南1-2-3");
  await branch.getByRole("button", { name: "保存" }).click();
  await expect(branch.getByText("保存しました。")).toBeVisible();
  await expect(branch).toContainText("Asia/Tokyo");
});

test("the owner sets lunch + dinner, an overnight Friday and a special closure", async ({
  page,
}) => {
  await openSettings(page);
  const hours = section(page, "営業時間");
  await hours.getByRole("button", { name: "月曜日に時間帯を追加" }).click();
  await hours.getByRole("button", { name: "月曜日に時間帯を追加" }).click();
  await hours.getByLabel("月曜日 1番目の開始時刻").fill("11:00");
  await hours.getByLabel("月曜日 1番目の終了時刻").fill("14:30");
  await hours.getByLabel("月曜日 2番目の開始時刻").fill("17:00");
  await hours.getByLabel("月曜日 2番目の終了時刻").fill("22:00");
  await hours.getByRole("button", { name: "金曜日に時間帯を追加" }).click();
  await hours.getByLabel("金曜日 1番目の開始時刻").fill("17:00");
  await hours.getByLabel("金曜日 1番目の終了時刻").fill("01:00");
  await expect(hours.getByTestId("day-5")).toContainText("翌日");
  await expect(hours.getByTestId("day-2")).toContainText("定休日");
  await hours.getByRole("button", { name: "保存", exact: true }).click();
  await expect(hours.getByText("保存しました。")).toBeVisible();

  // An overlapping period is refused with an explanation.
  await hours.getByRole("button", { name: "金曜日に時間帯を追加" }).click();
  await hours.getByLabel("金曜日 2番目の開始時刻").fill("23:00");
  await hours.getByLabel("金曜日 2番目の終了時刻").fill("23:30");
  await hours.getByRole("button", { name: "保存", exact: true }).click();
  await expect(hours.getByText(/時間帯が重なっています/)).toBeVisible();
  await hours.getByRole("button", { name: "金曜日 2番目の時間帯を削除" }).click();

  // Special closure tomorrow.
  await hours.getByRole("button", { name: "+ 特別営業日を追加" }).click();
  const form = hours.getByRole("form", { name: "特別営業日を追加" });
  await form.getByLabel("日付").fill(jstDate(1));
  await form.getByLabel("メモ").fill("臨時休業（設備点検）");
  await form.getByRole("radio", { name: "終日休業" }).check();
  await form.getByRole("button", { name: "保存" }).click();
  await expect(hours.getByText("特別営業日を保存しました。")).toBeVisible();
  await expect(hours.getByTestId("special-day")).toContainText("臨時休業（設備点検）");
  await expect(hours.getByTestId("special-day")).toContainText("休業");
});

test("the owner reviews tax rates and configures the receipt", async ({ page }) => {
  await openSettings(page);
  const tax = section(page, "税率設定");
  await expect(tax.getByTestId("tax-rate").filter({ hasText: "標準税率" })).toContainText("10%");
  await expect(tax.getByTestId("tax-rate").filter({ hasText: "軽減税率" })).toContainText("8%");
  await expect(tax).toContainText("税込");
  // Defaults cannot be removed; there is no remove button on them.
  await expect(
    tax.getByTestId("tax-rate").filter({ hasText: "標準税率" }).getByRole("button"),
  ).toHaveCount(0);

  const receipt = section(page, "レシート設定");
  await receipt.getByLabel("ヘッダーメッセージ").fill("いつもご来店ありがとうございます");
  await receipt.getByLabel("フッターメッセージ").fill("<b>またのお越しを</b>\nお待ちしております");
  await receipt.getByLabel(`店舗名（${RESTAURANT}）`).check();
  await receipt.getByLabel("拠点の住所").check();
  await receipt.getByLabel("拠点の電話番号").check();
  await expect(receipt.getByTestId("receipt-preview")).toContainText("TEL 03-1234-5678");
  await receipt.getByRole("button", { name: "保存" }).click();
  await expect(receipt.getByText("保存しました。")).toBeVisible();
});

test("after a reload every setting is still there", async ({ page }) => {
  await openSettings(page);
  await page.reload();
  await expect(section(page, "店舗情報").getByLabel("店舗名")).toHaveValue(RESTAURANT);
  await expect(section(page, "拠点情報").getByLabel("電話番号")).toHaveValue("03-1234-5678");
  const hours = section(page, "営業時間");
  await expect(hours.getByLabel("月曜日 2番目の開始時刻")).toHaveValue("17:00");
  await expect(hours.getByLabel("金曜日 1番目の終了時刻")).toHaveValue("01:00");
  await expect(hours.getByTestId("special-day")).toHaveCount(1);
  await expect(section(page, "レシート設定").getByLabel("ヘッダーメッセージ")).toHaveValue(
    "いつもご来店ありがとうございます",
  );
});

test("a stale save is refused with a conflict message and the newer values are loaded", async ({
  browser,
}) => {
  const first = await browser.newPage();
  const second = await browser.newPage();
  await openSettings(first);
  await openSettings(second);
  const b2 = section(second, "拠点情報");
  await b2.getByLabel("電話番号").fill("03-9999-0000");
  await b2.getByRole("button", { name: "保存" }).click();
  await expect(b2.getByText("保存しました。")).toBeVisible();

  const b1 = section(first, "拠点情報");
  await b1.getByLabel("電話番号").fill("03-1111-2222");
  await b1.getByRole("button", { name: "保存" }).click();
  await expect(b1.getByText(/他の人が先に変更しました/)).toBeVisible();
  await expect(b1.getByLabel("電話番号")).toHaveValue("03-9999-0000");
  // Put the published phone back for the receipt test.
  await b1.getByLabel("電話番号").fill("03-1234-5678");
  await b1.getByRole("button", { name: "保存" }).click();
  await expect(b1.getByText("保存しました。")).toBeVisible();
  await first.close();
  await second.close();
});

test("an earlier receipt is unchanged; a new receipt uses the new display settings", async ({
  page,
}) => {
  await rmsLogin(page, ownerEmail, OWNER_PASSWORD);
  await expect(page).toHaveURL(/\/tables/);
  const newReceiptId = await sellOne(page, "T-2");

  await page.goto(`${RMS_URL}/receipts/${oldReceiptId}`);
  const old = page.getByRole("article");
  await expect(old).toContainText("本店");
  await expect(old).not.toContainText("いつもご来店ありがとうございます");
  await expect(old).not.toContainText("03-1234-5678");

  await page.goto(`${RMS_URL}/receipts/${newReceiptId}`);
  const fresh = page.getByRole("article");
  await expect(fresh).toContainText(RESTAURANT);
  await expect(fresh).toContainText("東京都渋谷区神南1-2-3");
  await expect(fresh).toContainText("TEL 03-1234-5678");
  await expect(fresh).toContainText("いつもご来店ありがとうございます");
  // Restaurant-entered text is shown as text, never interpreted as markup.
  await expect(fresh).toContainText("<b>またのお越しを</b>");
  await expect(fresh.locator("b")).toHaveCount(0);
});

test("a cashier cannot open or change settings, even through the API", async ({
  page,
  browser,
}) => {
  const owner = await browser.newPage();
  await rmsLogin(owner, ownerEmail, OWNER_PASSWORD);
  await expect(owner).toHaveURL(/\/tables/);
  await owner.getByRole("link", { name: "管理", exact: true }).click();
  await owner.getByRole("link", { name: "スタッフ", exact: true }).click();
  const email = `cashier-${tenantId.slice(0, 6)}@settings-e2e.example.test`;
  const link = await inviteStaff(owner, email, "レジ 花子", "レジ担当");
  await owner.close();

  await activateNew(page, link, "e2e-cashier-password-1");
  await rmsLogin(page, email, "e2e-cashier-password-1");
  await expect(page).toHaveURL(/\/tables/);
  await expect(page.getByRole("link", { name: "設定", exact: true })).toHaveCount(0);
  await page.goto(`${RMS_URL}/admin/settings`);
  await expect(page.getByText("この操作を行う権限がありません。")).toBeVisible();
  expect((await rmsApi(page, "GET", "/settings")).status).toBe(403);
  for (const [method, path, body] of [
    ["PATCH", "/settings/receipt", { version: 1, footer: "乗っ取り" }],
    ["POST", "/settings/tax-rates", { rateBp: 500 }],
    ["PATCH", "/settings/restaurant", { version: 1, name: "乗っ取り" }],
  ] as const)
    expect((await rmsApi(page, method, path, body)).status).toBe(403);
});

test("a second branch keeps its own settings", async ({ page, browser }) => {
  // FORRES adds 二号店 for the same owner, who joins it with the current password.
  await signIn(page, op);
  await page.goto(`/restaurants/${tenantId}?tab=branches`);
  await page.getByRole("button", { name: "拠点を追加" }).click();
  await page.getByLabel("拠点名").fill("二号店");
  await page.getByLabel("プラン").selectOption("standard");
  await page.getByLabel("この拠点のオーナー（招待）").fill(ownerEmail);
  await page.getByRole("button", { name: "拠点を作成" }).click();
  const link = await page.getByTestId("one-time-secret").getByRole("textbox").inputValue();
  const activation = await browser.newPage();
  await activation.goto(link);
  await activation.getByLabel("現在のパスワード").fill(OWNER_PASSWORD);
  await activation.getByRole("button", { name: "有効化する" }).click();
  await expect(
    activation.getByText("アカウントの準備ができました。ログインしてください。"),
  ).toBeVisible();

  await openSettings(activation, "二号店");
  await expect(activation.getByTestId("settings-branch")).toContainText("設定中の店舗: 二号店");
  // Restaurant-wide information is shared; branch information, hours and receipt are not.
  await expect(section(activation, "店舗情報").getByLabel("店舗名")).toHaveValue(RESTAURANT);
  await expect(section(activation, "拠点情報").getByLabel("電話番号")).toHaveValue("");
  await expect(section(activation, "営業時間").getByTestId("day-1")).toContainText("定休日");
  await expect(section(activation, "営業時間").getByTestId("special-day")).toHaveCount(0);
  await expect(section(activation, "レシート設定").getByLabel("ヘッダーメッセージ")).toHaveValue(
    "",
  );
  await activation.close();
});

test("phone layout: the settings screen fits a 390px screen", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await openSettings(page, "本店");
  await expect(section(page, "営業時間")).toBeVisible();
  const overflow = await page.evaluate(() =>
    [document.querySelector("header"), document.querySelector("header + section")].map((el) =>
      el ? el.scrollWidth - el.clientWidth : 999,
    ),
  );
  expect(overflow).toEqual([0, 0]);
  await section(page, "営業時間").scrollIntoViewIfNeeded();
  await expect(
    section(page, "営業時間").getByRole("button", { name: "保存", exact: true }),
  ).toBeVisible();
  await context.close();
});
