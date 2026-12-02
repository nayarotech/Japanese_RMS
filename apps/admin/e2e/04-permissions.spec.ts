/** A Support operator: can view and help with invitations, cannot provision, change plans, suspend or reset. */
import { expect, test } from "@playwright/test";
import {
  type Operator,
  fillWizard,
  resetRateLimits,
  setupOperatorInBrowser,
  signIn,
  uniqueName,
} from "./support";

test.describe.configure({ mode: "serial" });

let support: Operator;
let tenantId: string;

test.beforeAll(async ({ browser }) => {
  await resetRateLimits();
  const page = await browser.newPage();
  const ops = await setupOperatorInBrowser(page, "operations_admin");
  support = await setupOperatorInBrowser(page, "support");
  await signIn(page, ops);
  const name = uniqueName("E2E権限店");
  await fillWizard(page, {
    name,
    ownerEmail: `perm-${name.slice(-6)}@restaurant-e2e.example.test`,
  });
  await page.getByRole("button", { name: "作成する" }).click();
  await page.getByRole("link", { name: "店舗詳細を開く" }).click();
  await expect(page.getByTestId("restaurant-name")).toBeVisible();
  tenantId = page.url().split("/restaurants/")[1]?.split("?")[0] ?? "";
  await page.close();
});
test.beforeEach(async ({ page }) => {
  await resetRateLimits();
  await signIn(page, support);
});

test("Support sees the console without provisioning controls", async ({ page }) => {
  await expect(page.getByText("サポート")).toBeVisible();
  await expect(page.getByRole("link", { name: "店舗を新規作成" })).toHaveCount(0);
  await page.goto("/restaurants");
  await expect(page.getByRole("link", { name: "店舗を新規作成" })).toHaveCount(0);
  await page.goto("/restaurants/new");
  await expect(page.getByText("この操作を行う権限がありません。")).toBeVisible();
});

test("Support cannot suspend, change plans or manage owner access; can manage invitations", async ({
  page,
}) => {
  await page.goto(`/restaurants/${tenantId}`);
  await expect(page.getByRole("button", { name: "店舗を停止" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "編集" })).toHaveCount(0);
  await page.getByRole("tab", { name: "店舗・契約" }).click();
  await expect(page.getByRole("button", { name: "プランを変更" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "拠点を追加" })).toHaveCount(0);
  await page.getByRole("tab", { name: "アカウント・招待" }).click();
  await expect(page.getByRole("button", { name: "再設定リンク" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "取り消す" })).toBeVisible();
  await expect(page.getByRole("button", { name: "招待リンクを発行" })).toBeVisible();
});

test("the API refuses Support even when the UI is bypassed", async ({ page }) => {
  await page.goto("/");
  const status = await page.evaluate(async (id) => {
    const me = (await (await fetch("/api/v1/platform/auth/me")).json()) as { csrfToken: string };
    const res = await fetch(`/api/v1/platform/restaurants/${id}/suspend`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": me.csrfToken },
      body: JSON.stringify({ reason: "bypass attempt", confirmName: "x" }),
    });
    return res.status;
  }, tenantId);
  expect(status).toBe(403);
});
