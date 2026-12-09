/**
 * Phase 2C, the employee lifecycle in a real browser (pilot checklist S-1..S-5):
 * FORRES creates the restaurant -> the owner activates and signs in to the RMS -> opens スタッフ管理 -> invites a
 * cashier, a waiter and kitchen staff -> each activates and lands on their role's screen -> the cashier cannot reach
 * staff management -> the owner changes a role (old permissions gone), disables and re-enables access -> FORRES adds a
 * second branch for the same owner -> branch selection at sign-in, a person with different roles per branch, and
 * cross-branch / unauthorized API calls refused. Phone-sized layout at the end.
 */
import { type Browser, type Page, expect, test } from "@playwright/test";
import { RMS_URL } from "./env";
import {
  type Operator,
  activateNew,
  fillWizard,
  inviteStaff as invite,
  rmsApi,
  rmsLogin,
  resetRateLimits,
  setupOperatorInBrowser,
  signIn,
  uniqueName,
} from "./support";

test.describe.configure({ mode: "serial" });

const OWNER_PASSWORD = "e2e-owner-password-123";
const STAFF_PASSWORD = "e2e-staff-password-456";
let op: Operator;
let ownerEmail: string;
let tenantId: string;
let tag: string;
const staff = {
  cashier: { email: "", name: "レジ 花子" },
  waiter: { email: "", name: "ホール 次郎" },
  kitchen: { email: "", name: "キッチン 三郎" },
};

test.beforeAll(async ({ browser }) => {
  await resetRateLimits();
  const page = await browser.newPage();
  op = await setupOperatorInBrowser(page, "operations_admin");
  await signIn(page, op);
  const name = uniqueName("E2Eスタッフ店");
  tag = name.slice(-6);
  ownerEmail = `owner-${tag}@staff-e2e.example.test`;
  for (const role of ["cashier", "waiter", "kitchen"] as const)
    staff[role].email = `${role}-${tag}@staff-e2e.example.test`;
  await fillWizard(page, { name, ownerEmail, plan: "standard" });
  await page.getByRole("button", { name: "作成する" }).click();
  const activationUrl = await page.getByTestId("one-time-secret").getByRole("textbox").inputValue();
  await page.getByRole("link", { name: "店舗詳細を開く" }).click();
  await expect(page.getByTestId("restaurant-name")).toBeVisible();
  tenantId = page.url().split("/restaurants/")[1]?.split("?")[0] ?? "";
  await activateNew(page, activationUrl, OWNER_PASSWORD);
  await page.close();
});
test.beforeEach(async () => {
  await resetRateLimits();
});

// ---------------------------------------------------------------- helpers

async function ownerPage(browser: Browser, branch?: string): Promise<Page> {
  const page = await browser.newPage();
  await rmsLogin(page, ownerEmail, OWNER_PASSWORD, branch);
  await expect(page).toHaveURL(/\/tables/);
  // Setup screens are tabs under 管理 (Manage).
  await page.getByRole("link", { name: "管理", exact: true }).click();
  await page.getByRole("link", { name: "スタッフ", exact: true }).click();
  await expect(page.getByRole("heading", { name: "スタッフ管理" })).toBeVisible();
  return page;
}

async function openMember(page: Page, name: string) {
  await page.getByRole("button", { name: `${name}の詳細` }).click();
  const dialog = page.getByRole("dialog", { name });
  await expect(dialog.getByRole("heading", { name: "店舗と役割" })).toBeVisible();
  return dialog;
}

const apiStatus = async (page: Page, method: string, path: string, body?: object) =>
  (await rmsApi(page, method, path, body)).status;

// ---------------------------------------------------------------- the lifecycle

test("the owner opens Staff Management and sees their own account", async ({ browser }) => {
  const page = await ownerPage(browser);
  const me = page.getByTestId("staff-row").filter({ hasText: ownerEmail });
  await expect(me).toContainText("（あなた）");
  await expect(me).toContainText("オーナー");
  await expect(page.getByTestId("current-branch")).toHaveText("本店");
  await page.close();
});

test("the owner invites a cashier, who activates and lands on the table map (POS)", async ({
  browser,
}) => {
  const owner = await ownerPage(browser);
  const link = await invite(owner, staff.cashier.email, staff.cashier.name, "レジ担当");
  await owner.close();

  const page = await browser.newPage();
  await page.goto(link);
  await expect(page.getByText(/レジ担当として招待されています/)).toBeVisible();
  await page.getByLabel("パスワードを設定").fill(STAFF_PASSWORD);
  await page.getByLabel("パスワード（確認）").fill(STAFF_PASSWORD);
  await page.getByRole("button", { name: "有効化する" }).click();
  await page.getByRole("link", { name: "ログインへ" }).click();
  await rmsLogin(page, staff.cashier.email, STAFF_PASSWORD);
  await expect(page).toHaveURL(/\/tables/);
  await expect(page.getByRole("heading", { name: "テーブルマップ" })).toBeVisible();

  // No staff management for a cashier: no 管理 entry at all, refused on the page and by the API.
  await expect(page.getByRole("link", { name: "管理", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "スタッフ", exact: true })).toHaveCount(0);
  await page.goto(`${RMS_URL}/admin/staff`);
  await expect(page.getByText("この操作を行う権限がありません。")).toBeVisible();
  expect(await apiStatus(page, "GET", "/staff/members")).toBe(403);
  await page.close();
});

test("a waiter activates and lands on Floor; kitchen staff land on Kitchen", async ({
  browser,
}) => {
  const owner = await ownerPage(browser);
  const waiterLink = await invite(owner, staff.waiter.email, staff.waiter.name, "ホール担当");
  const kitchenLink = await invite(owner, staff.kitchen.email, staff.kitchen.name, "キッチン担当");
  // The invitations tab lists both as waiting.
  await owner.getByRole("tab", { name: "招待" }).click();
  await expect(
    owner.getByTestId("invitation-row").filter({ hasText: staff.waiter.email }),
  ).toContainText("承諾待ち");
  await owner.close();

  for (const [link, role, url, heading] of [
    [waiterLink, "waiter", /\/floor/, "フロア"],
    [kitchenLink, "kitchen", /\/kitchen/, "キッチン"],
  ] as const) {
    const page = await browser.newPage();
    await activateNew(page, link, STAFF_PASSWORD);
    await rmsLogin(page, staff[role].email, STAFF_PASSWORD);
    await expect(page).toHaveURL(url);
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await page.close();
  }
});

test("a role change applies immediately: the old permissions are gone", async ({ browser }) => {
  const cashier = await browser.newPage();
  await rmsLogin(cashier, staff.cashier.email, STAFF_PASSWORD);
  await expect(cashier.getByRole("link", { name: "テーブル", exact: true })).toBeVisible();

  const owner = await ownerPage(browser);
  const dialog = await openMember(owner, staff.cashier.name);
  await dialog
    .getByTestId("membership-本店")
    .getByRole("combobox", { name: "役割", exact: true })
    .selectOption({ label: "キッチン担当" });
  await dialog.getByRole("button", { name: "役割を変更" }).click();
  const confirm = owner.getByRole("dialog", { name: "役割を変更しますか？" });
  await expect(confirm).toContainText("レジ担当からキッチン担当に変更");
  await confirm.getByRole("button", { name: "役割を変更" }).click();
  await expect(dialog.getByText("役割をキッチン担当に変更しました。")).toBeVisible();
  await owner.close();

  // The cashier's already-open browser: same session, new role on the next request.
  await cashier.reload();
  await expect(cashier.getByRole("link", { name: "キッチン", exact: true })).toBeVisible();
  await expect(cashier.getByRole("link", { name: "テーブル", exact: true })).toHaveCount(0);
  expect(await apiStatus(cashier, "GET", "/floor/tables")).toBe(403);
  await cashier.close();
});

test("disabling a member ends their access; re-enabling lets them sign in again", async ({
  browser,
}) => {
  const waiter = await browser.newPage();
  await rmsLogin(waiter, staff.waiter.email, STAFF_PASSWORD);
  await expect(waiter).toHaveURL(/\/floor/);

  const owner = await ownerPage(browser);
  let dialog = await openMember(owner, staff.waiter.name);
  await dialog.getByRole("button", { name: "無効化" }).click();
  let confirm = owner.getByRole("dialog", { name: "アクセスを無効化しますか？" });
  await confirm.getByLabel("理由").fill("退職のため");
  await confirm.getByRole("button", { name: "無効化" }).click();
  await expect(
    dialog.getByText("アクセスを無効化しました。開いていた画面はログアウトされました。"),
  ).toBeVisible();
  await expect(dialog.getByTestId("membership-本店")).toContainText("無効");

  // The waiter's open screen loses access; signing in again is refused.
  await waiter.goto(`${RMS_URL}/tables`);
  await expect(waiter).toHaveURL(/\/login/);
  await rmsLogin(waiter, staff.waiter.email, STAFF_PASSWORD);
  await expect(
    waiter.getByText("このアカウントにはこの店舗へのアクセス権がありません。"),
  ).toBeVisible();

  await dialog.getByRole("button", { name: "再有効化" }).click();
  confirm = owner.getByRole("dialog", { name: "アクセスを再有効化しますか？" });
  await confirm.getByLabel("理由").fill("復職のため");
  await confirm.getByRole("button", { name: "再有効化" }).click();
  await expect(
    dialog.getByText("アクセスを再有効化しました。再びログインできます。"),
  ).toBeVisible();
  await owner.getByRole("button", { name: "閉じる" }).last().click(); // the footer button (the header × has the same name)
  // The list shows the history-preserving status filter.
  await owner.getByLabel("状態").selectOption({ label: "有効" });
  await expect(
    owner.getByTestId("staff-row").filter({ hasText: staff.waiter.email }),
  ).toBeVisible();
  dialog = await openMember(owner, staff.waiter.name);
  await expect(dialog.getByTestId("membership-本店")).toContainText("有効");
  await owner.close();

  await rmsLogin(waiter, staff.waiter.email, STAFF_PASSWORD);
  await expect(waiter).toHaveURL(/\/floor/);
  await waiter.close();
});

test("the owner issues a password-reset link; the employee resets and old sessions end", async ({
  browser,
}) => {
  const kitchen = await browser.newPage();
  await rmsLogin(kitchen, staff.kitchen.email, STAFF_PASSWORD);
  await expect(kitchen).toHaveURL(/\/kitchen/);

  const owner = await ownerPage(browser);
  const dialog = await openMember(owner, staff.kitchen.name);
  await dialog.getByRole("button", { name: "パスワード再設定リンクを作成" }).click();
  const resetUrl = await dialog.getByTestId("one-time-link").getByRole("textbox").inputValue();
  expect(resetUrl).toMatch(/\/reset-password#[A-Za-z0-9_-]{43}$/);
  await owner.close();

  const reset = await browser.newPage();
  await reset.goto(resetUrl);
  await reset.locator('input[name="password"]').fill("e2e-staff-new-password-789");
  await reset.locator('input[name="confirm"]').fill("e2e-staff-new-password-789");
  await reset.getByRole("button", { name: "パスワードを保存" }).click();
  await expect(
    reset.getByText(/パスワードを変更し、すべての端末からログアウトしました/),
  ).toBeVisible();
  // Single use.
  await reset.goto("about:blank");
  await reset.goto(resetUrl);
  await expect(reset.getByText(/無効か、有効期限が切れています/)).toBeVisible();
  await reset.close();

  await kitchen.reload();
  await expect(kitchen).toHaveURL(/\/login/);
  await rmsLogin(kitchen, staff.kitchen.email, "e2e-staff-new-password-789");
  await expect(kitchen).toHaveURL(/\/kitchen/);
  await kitchen.close();
});

test("multi-branch: branch selection at sign-in, a different role per branch, cross-branch refusals", async ({
  page,
  browser,
}) => {
  // FORRES adds a second branch with the SAME owner (existing account: confirms with the current password).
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
  await activation.close();

  // The owner now chooses a branch at sign-in; the chosen branch is shown in the app.
  const owner = await ownerPage(browser, "本店");
  await expect(owner.getByTestId("current-branch")).toHaveText("本店");
  // Both branches are managed: the kitchen employee gets 二号店 as floor staff.
  await owner.getByLabel("店舗").selectOption({ label: "本店" });
  const dialog = await openMember(owner, staff.kitchen.name);
  const add = dialog.getByRole("form", { name: "別の店舗を追加" });
  await add.getByRole("combobox", { name: "店舗", exact: true }).selectOption({ label: "二号店" });
  await add
    .getByRole("combobox", { name: "役割", exact: true })
    .selectOption({ label: "ホール担当" });
  await add.getByRole("button", { name: "追加", exact: true }).click();
  await expect(dialog.getByText("二号店に追加しました。")).toBeVisible();
  await expect(dialog.getByTestId("membership-二号店")).toContainText("ホール担当");
  await owner.close();

  const emp = await browser.newPage();
  await rmsLogin(emp, staff.kitchen.email, "e2e-staff-new-password-789", "二号店");
  await expect(emp).toHaveURL(/\/floor/); // waiter's home at 二号店
  // At 二号店 this person is floor staff: kitchen and staff management are refused.
  expect(await apiStatus(emp, "GET", "/kitchen/tickets")).toBe(403);
  expect(await apiStatus(emp, "GET", "/staff/members")).toBe(403);
  expect(
    await apiStatus(emp, "POST", "/staff/invitations", {
      email: "x@example.test",
      role: "manager",
      locationId: tenantId,
    }),
  ).toBe(403);
  // Switching branch = sign out and sign in again, choosing 本店: kitchen there.
  await rmsLogin(emp, staff.kitchen.email, "e2e-staff-new-password-789", "本店");
  await expect(emp).toHaveURL(/\/kitchen/);
  expect(await apiStatus(emp, "GET", "/kitchen/tickets")).toBe(200);
  await emp.close();
});

test("phone layout: staff list and invitation form fit a 390px screen", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await rmsLogin(page, ownerEmail, OWNER_PASSWORD, "本店");
  await expect(page).toHaveURL(/\/tables/);
  await page.goto(`${RMS_URL}/admin/staff`);
  await expect(page.getByRole("heading", { name: "スタッフ管理" })).toBeVisible();
  await expect(page.getByTestId("staff-row").first()).toBeVisible();
  // The console shell clips at the root, so measure the header and the content area themselves.
  const overflow = await page.evaluate(() =>
    [document.querySelector("header"), document.querySelector("header + section")].map((el) =>
      el ? el.scrollWidth - el.clientWidth : 999,
    ),
  );
  expect(overflow).toEqual([0, 0]);
  await expect(page.getByRole("button", { name: "+ スタッフを招待" })).toBeInViewport();
  await page.getByRole("button", { name: "+ スタッフを招待" }).click();
  const dialog = page.getByRole("dialog", { name: "スタッフを招待" });
  await expect(dialog.getByRole("button", { name: "確認へ" })).toBeInViewport();
  await context.close();
});
