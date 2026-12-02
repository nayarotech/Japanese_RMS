/** Basic responsive behaviour on a phone-sized viewport. */
import { expect, test } from "@playwright/test";
import { type Operator, resetRateLimits, setupOperatorInBrowser, signIn } from "./support";

test.use({ viewport: { width: 390, height: 844 } });

let op: Operator;
test.beforeAll(async ({ browser }) => {
  await resetRateLimits();
  const page = await browser.newPage();
  op = await setupOperatorInBrowser(page, "support");
  await page.close();
});

test("sign-in and console work on a phone without horizontal page scrolling", async ({ page }) => {
  await resetRateLimits();
  await signIn(page, op);
  for (const path of ["/", "/restaurants", "/audit", "/invitations"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow, path).toBeLessThanOrEqual(1);
  }
  await expect(page.getByRole("navigation", { name: "メインメニュー" })).toBeHidden();
  await page.getByRole("button", { name: "メニュー" }).click();
  const nav = page.getByRole("navigation", { name: "メインメニュー" });
  await expect(nav).toBeVisible();
  await nav.getByRole("link", { name: "店舗管理" }).click();
  await expect(page).toHaveURL(/\/restaurants$/);
  await expect(nav).toBeHidden();
});
