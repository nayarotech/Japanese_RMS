/** Restaurant operations in a real browser (Operations Admin). */
import { expect, test } from "@playwright/test";
import {
  type Operator,
  completeStepUp,
  expireStepUp,
  fillWizard,
  resetRateLimits,
  setupOperatorInBrowser,
  signIn,
  sql,
  uniqueName,
  browserStorage,
} from "./support";

test.describe.configure({ mode: "serial" });

let op: Operator;
let restaurantName: string;
let tenantId: string;

test.beforeAll(async ({ browser }) => {
  await resetRateLimits();
  const page = await browser.newPage();
  op = await setupOperatorInBrowser(page, "operations_admin");
  await page.close();
});
test.beforeEach(async ({ page }) => {
  await resetRateLimits();
  await signIn(page, op);
});

test("dashboard figures equal the database", async ({ page }) => {
  await page.goto("/");
  const [counts] = await sql<{ total: string; active: string; branches: string }>(
    `SELECT (SELECT count(*) FROM app.tenants) AS total,
            (SELECT count(*) FROM app.tenants WHERE status = 'active') AS active,
            (SELECT count(*) FROM app.locations) AS branches`,
  );
  await expect(page.getByTestId("metric-restaurants-total")).toContainText(counts?.total ?? "x");
  await expect(page.getByTestId("metric-restaurants-active")).toContainText(counts?.active ?? "x");
  await expect(page.getByTestId("metric-branches-total")).toContainText(counts?.branches ?? "x");
  await expect(page.getByText(/売上・決済データはこのコンソールでは扱いません/)).toBeVisible();
});

test("create a restaurant with the wizard; the activation link is shown once and copies", async ({
  page,
}) => {
  restaurantName = uniqueName("E2E食堂");
  await fillWizard(page, {
    name: restaurantName,
    ownerEmail: `owner-${restaurantName.slice(-6)}@restaurant-e2e.example.test`,
    plan: "basic",
  });
  await page.getByRole("button", { name: "作成する" }).click();
  await expect(page.getByRole("heading", { name: "店舗を作成しました" })).toBeVisible();
  const secret = page.getByTestId("one-time-secret");
  const link = await secret.getByRole("textbox").inputValue();
  expect(link).toMatch(/^http:\/\/localhost:3200\/invite#[A-Za-z0-9_-]{43}$/);
  await secret.getByRole("button", { name: "コピー" }).click();
  await expect(secret.getByRole("button", { name: "コピーしました" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
  const storage = await browserStorage(page);
  expect(storage).not.toContain(link.split("#")[1] ?? "x");
  await page.getByRole("link", { name: "店舗詳細を開く" }).click();
  await expect(page.getByTestId("restaurant-name")).toHaveText(restaurantName);
  tenantId = page.url().split("/restaurants/")[1]?.split("?")[0] ?? "";
  // The token is stored only as a hash.
  const stored = await sql<{ n: string }>(
    "SELECT count(*) AS n FROM app.user_invitations WHERE encode(token_hash, 'base64') LIKE $1",
    [`%${link.split("#")[1] ?? ""}%`],
  );
  expect(stored[0]?.n).toBe("0");
});

test("a retry after a dropped response does not create a duplicate", async ({ page }) => {
  const name = uniqueName("E2E再送");
  await fillWizard(page, {
    name,
    ownerEmail: `retry-${name.slice(-6)}@restaurant-e2e.example.test`,
  });
  let dropped = false;
  await page.route("**/api/v1/platform/restaurants", async (route) => {
    if (route.request().method() === "POST" && !dropped) {
      dropped = true;
      await route.fetch(); // the server receives and commits the request...
      await route.abort("connectionreset"); // ...but the browser never sees the answer
      return;
    }
    await route.continue();
  });
  await page.getByRole("button", { name: "作成する" }).click();
  await expect(page.getByText(/同じ内容は二重に作成されません/)).toBeVisible();
  await page.getByRole("button", { name: "再送信" }).click();
  await expect(page.getByRole("heading", { name: "店舗を作成しました" })).toBeVisible();
  await expect(page.getByText(/招待リンクは安全のため再表示できません/)).toBeVisible();
  const rows = await sql<{ n: string }>("SELECT count(*) AS n FROM app.tenants WHERE name = $1", [
    name,
  ]);
  expect(rows[0]?.n).toBe("1");
  // The lost link can be replaced from the accounts tab.
  await page.getByRole("link", { name: "招待を再発行" }).click();
  await expect(page.getByRole("tab", { name: "アカウント・招待", selected: true })).toBeVisible();
});

test("restaurant list: search, filter, sort and pagination run on the server", async ({ page }) => {
  await page.goto("/restaurants");
  await page.getByLabel("店舗を検索").fill(restaurantName);
  await page.getByRole("button", { name: "検索" }).click();
  await expect(page.getByRole("link", { name: restaurantName })).toBeVisible();
  await expect(page.getByText("1 件", { exact: true })).toBeVisible();
  await page.getByLabel("プランで絞り込み").selectOption("standard");
  await expect(page.getByText("条件に一致する店舗はありません。")).toBeVisible();
  await page.goto("/restaurants?sort=name_asc&page=1");
  await expect(page.getByLabel("並び順")).toHaveValue("name_asc");
  const next = page.getByRole("button", { name: "次へ" });
  if (await next.isEnabled()) {
    const request = page.waitForRequest(
      (r) => r.url().includes("/api/v1/platform/restaurants?") && r.url().includes("page=2"),
    );
    await next.click();
    await request;
    await expect(page).toHaveURL(/page=2/);
  }
});

test("edit the restaurant profile", async ({ page }) => {
  await page.goto(`/restaurants/${tenantId}`);
  await page.getByRole("button", { name: "編集" }).click();
  await page.getByLabel("担当者電話番号").fill("03-1234-5678");
  await page.getByLabel("社内メモ").fill("<script>alert(1)</script> 初回訪問済み");
  await page.getByRole("button", { name: "保存" }).click();
  await expect(page.getByText("保存しました。")).toBeVisible();
  // Restaurant-provided text is rendered as text, never as HTML.
  await expect(page.getByText("<script>alert(1)</script> 初回訪問済み")).toBeVisible();
});

test("add a branch with its own subscription and owner invitation", async ({ page }) => {
  await page.goto(`/restaurants/${tenantId}?tab=branches`);
  await page.getByRole("button", { name: "拠点を追加" }).click();
  await page.getByLabel("拠点名").fill("渋谷店");
  await page.getByLabel("プラン").selectOption("standard");
  await page
    .getByLabel("この拠点のオーナー（招待）")
    .fill(`branch-${tenantId.slice(0, 6)}@restaurant-e2e.example.test`);
  await page.getByRole("button", { name: "拠点を作成" }).click();
  await expect(page.getByTestId("one-time-secret")).toBeVisible();
  await expect(page.getByRole("heading", { name: "渋谷店" })).toBeVisible();
});

test("plan change requires step-up and keeps history", async ({ page }) => {
  await page.goto(`/restaurants/${tenantId}?tab=branches`);
  await expireStepUp(op);
  const main = page.locator("section", { has: page.getByRole("heading", { name: "本店" }) });
  await main.getByRole("button", { name: "プランを変更" }).click();
  const dialog = page.getByRole("dialog", { name: /プラン変更/ });
  await dialog.getByLabel("プラン").selectOption("standard");
  await dialog.getByLabel("変更理由・メモ").fill("オーナー依頼によるアップグレード");
  await dialog.getByRole("button", { name: "プランを変更" }).click();
  await completeStepUp(page, op);
  await expect(dialog).toBeHidden();
  await expect(main.getByText("オンライン注文").first()).toBeVisible();
  await main.getByText(/契約履歴（2 件）/).click();
  await expect(
    main.getByRole("table", { name: "契約履歴" }).getByRole("cell", { name: "終了", exact: true }),
  ).toBeVisible();
});

test("branch subscription suspension affects only that branch", async ({ page }) => {
  await page.goto(`/restaurants/${tenantId}?tab=branches`);
  const shibuya = page.locator("section", { has: page.getByRole("heading", { name: "渋谷店" }) });
  const main = page.locator("section", { has: page.getByRole("heading", { name: "本店" }) });
  await shibuya.getByRole("button", { name: "契約を停止" }).click();
  const dialog = page.getByRole("dialog", { name: /この拠点の契約を停止しますか/ });
  await dialog.getByLabel("理由").fill("お支払い確認中");
  await dialog.getByRole("button", { name: "契約を停止" }).click();
  await expect(dialog).toBeHidden();
  await expect(shibuya.getByText("現在この拠点では有料機能を利用できません。")).toBeVisible();
  await expect(main.getByText("現在この拠点では有料機能を利用できません。")).toBeHidden();
  await expect(page.getByTestId("restaurant-name")).toBeVisible();
  await shibuya.getByRole("button", { name: "契約停止を解除" }).click();
  const re = page.getByRole("dialog", { name: /契約停止を解除しますか/ });
  await re.getByLabel("理由").fill("入金確認");
  await re.getByRole("button", { name: "契約停止を解除" }).click();
  await expect(shibuya.getByRole("button", { name: "契約を停止" })).toBeVisible();
});

test("suspend and reactivate the restaurant (type-to-confirm + step-up)", async ({ page }) => {
  await page.goto(`/restaurants/${tenantId}`);
  await expireStepUp(op);
  await page.getByRole("button", { name: "店舗を停止" }).click();
  const dialog = page.getByRole("dialog", { name: "店舗を停止しますか？" });
  await dialog.getByLabel("理由").fill("契約違反の調査");
  const confirm = dialog.getByRole("button", { name: "店舗を停止" });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(/と入力してください/).fill(restaurantName);
  await confirm.click();
  await completeStepUp(page, op);
  await expect(page.getByText(/この店舗は停止中です/)).toBeVisible();
  const [t] = await sql<{ status: string }>("SELECT status FROM app.tenants WHERE id = $1", [
    tenantId,
  ]);
  expect(t?.status).toBe("suspended");
  await page.getByRole("button", { name: "停止を解除" }).click();
  const re = page.getByRole("dialog", { name: "停止を解除しますか？" });
  await re.getByLabel("理由").fill("調査完了");
  await re.getByRole("button", { name: "停止を解除" }).click();
  await expect(page.getByText(/この店舗は停止中です/)).toBeHidden();
});

test("audit history shows who did what, with filters and no edit controls", async ({ page }) => {
  await page.goto(`/restaurants/${tenantId}?tab=history`);
  await expect(page.getByRole("cell", { name: /店舗を作成/ })).toBeVisible();
  await expect(page.getByRole("cell", { name: /店舗を停止/ })).toBeVisible();
  await page.goto("/audit");
  await page.getByLabel(/^操作/).selectOption("platform.subscription");
  await page.getByRole("button", { name: "絞り込む" }).click();
  await expect(page.locator("td span.font-mono").first()).toHaveText(/^platform\.subscription/);
  const actions = await page.locator("td span.font-mono").allTextContents();
  expect(actions.length).toBeGreaterThan(0);
  for (const a of actions) expect(a.startsWith("platform.subscription")).toBe(true);
  await expect(page.getByRole("button", { name: /削除|編集/ })).toHaveCount(0);
});
