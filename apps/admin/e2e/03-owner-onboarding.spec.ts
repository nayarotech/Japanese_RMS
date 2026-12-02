/**
 * The invited owner, end to end in a real browser: FORRES creates the restaurant in the console, the owner opens the
 * one-time link in the restaurant app, sets a password and signs in to the EXISTING RMS. Then FORRES issues a reset
 * link and disables / re-enables the owner's access to that restaurant.
 */
import { type Page, expect, test } from "@playwright/test";
import { RMS_URL } from "./env";
import {
  type Operator,
  completeStepUp,
  expireStepUp,
  fillWizard,
  resetRateLimits,
  setupOperatorInBrowser,
  signIn,
  uniqueName,
} from "./support";

test.describe.configure({ mode: "serial" });

const OWNER_PASSWORD = "e2e-owner-password-123";
let op: Operator;
let ownerEmail: string;
let tenantId: string;
let activationUrl: string;

test.beforeAll(async ({ browser }) => {
  await resetRateLimits();
  const page = await browser.newPage();
  op = await setupOperatorInBrowser(page, "operations_admin");
  await signIn(page, op);
  const name = uniqueName("E2Eオーナー店");
  ownerEmail = `owner-${name.slice(-6)}@restaurant-e2e.example.test`;
  await fillWizard(page, { name, ownerEmail, plan: "standard" });
  await page.getByRole("button", { name: "作成する" }).click();
  activationUrl = await page.getByTestId("one-time-secret").getByRole("textbox").inputValue();
  await page.getByRole("link", { name: "店舗詳細を開く" }).click();
  await expect(page.getByTestId("restaurant-name")).toBeVisible();
  tenantId = page.url().split("/restaurants/")[1]?.split("?")[0] ?? "";
  await page.close();
});
test.beforeEach(async () => {
  await resetRateLimits();
});

async function ownerLogin(page: Page, password: string) {
  await page.goto(`${RMS_URL}/login`);
  await page.getByLabel("メールアドレス").fill(ownerEmail);
  await page.getByLabel("パスワード").fill(password);
  await page.getByRole("button", { name: "ログイン" }).click();
}

test("the owner activates the account from the link and signs in to the RMS", async ({ page }) => {
  await page.goto(activationUrl);
  // The token is read from the fragment and removed from the address bar.
  await expect(page).toHaveURL(`${RMS_URL}/invite`);
  await expect(page.getByText(/オーナーとして招待されています/)).toBeVisible();
  await page.getByLabel("パスワードを設定").fill(OWNER_PASSWORD);
  await page.getByLabel("パスワード（確認）").fill(OWNER_PASSWORD);
  await page.getByRole("button", { name: "有効化する" }).click();
  await expect(
    page.getByText("アカウントの準備ができました。ログインしてください。"),
  ).toBeVisible();
  await page.getByRole("link", { name: "ログインへ" }).click();
  await ownerLogin(page, OWNER_PASSWORD);
  await expect(page).toHaveURL(/\/tables/);
  await expect(page.getByRole("heading", { name: "テーブルマップ" })).toBeVisible();
});

test("the same link cannot be used twice", async ({ page }) => {
  await page.goto(activationUrl);
  await expect(page.getByText(/このリンクは無効か、有効期限が切れています/)).toBeVisible();
});

test("FORRES issues a password-reset link; the owner resets and old sessions end", async ({
  page,
  browser,
}) => {
  const ownerContext = await browser.newContext();
  const ownerPage = await ownerContext.newPage();
  await ownerLogin(ownerPage, OWNER_PASSWORD);
  await expect(ownerPage).toHaveURL(/\/tables/);

  await signIn(page, op);
  await page.goto(`/restaurants/${tenantId}?tab=accounts`);
  await page.getByRole("button", { name: "再設定リンク" }).click();
  const resetUrl = await page.getByTestId("one-time-secret").getByRole("textbox").inputValue();
  expect(resetUrl).toMatch(/\/reset-password#[A-Za-z0-9_-]{43}$/);

  const resetPage = await browser.newPage();
  await resetPage.goto(resetUrl);
  // The RMS reset page puts the hint inside the <label>, so the fields are addressed by name.
  await resetPage.locator('input[name="password"]').fill("e2e-owner-new-password-456");
  await resetPage.locator('input[name="confirm"]').fill("e2e-owner-new-password-456");
  await resetPage.getByRole("button", { name: "パスワードを保存" }).click();
  await expect(
    resetPage.getByText(/パスワードを変更し、すべての端末からログアウトしました/),
  ).toBeVisible();
  await resetPage.close();

  // The owner's previously signed-in browser is signed out.
  await ownerPage.reload();
  await expect(ownerPage).toHaveURL(/\/login/);
  await ownerLogin(ownerPage, "e2e-owner-new-password-456");
  await expect(ownerPage).toHaveURL(/\/tables/);
  await ownerContext.close();
});

test("disabling the owner's access ends it for this restaurant; re-enabling restores it", async ({
  page,
  browser,
}) => {
  await signIn(page, op);
  await page.goto(`/restaurants/${tenantId}?tab=accounts`);
  await expireStepUp(op);
  await page.getByRole("button", { name: "無効化" }).click();
  const dialog = page.getByRole("dialog", { name: /のアクセスを無効化しますか/ });
  await dialog.getByLabel("理由").fill("オーナー交代のため");
  await dialog.getByRole("button", { name: "無効化" }).click();
  await completeStepUp(page, op);
  await expect(page.getByRole("button", { name: "再有効化" })).toBeVisible();

  const ownerPage = await browser.newPage();
  await ownerLogin(ownerPage, "e2e-owner-new-password-456");
  await expect(
    ownerPage.getByText("このアカウントにはこの店舗へのアクセス権がありません。"),
  ).toBeVisible();

  await page.getByRole("button", { name: "再有効化" }).click();
  const re = page.getByRole("dialog", { name: /のアクセスを再有効化しますか/ });
  await re.getByLabel("理由").fill("確認完了");
  await re.getByRole("button", { name: "再有効化" }).click();
  await expect(page.getByRole("button", { name: "無効化" })).toBeVisible();
  await ownerLogin(ownerPage, "e2e-owner-new-password-456");
  await expect(ownerPage).toHaveURL(/\/tables/);
  await ownerPage.close();
});
