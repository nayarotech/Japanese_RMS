/** Operator authentication in a real browser: setup, password + TOTP, recovery code, failures, expiry, logout. */
import { expect, test } from "@playwright/test";
import { ADMIN_URL } from "./env";
import {
  type Operator,
  freshCode,
  resetRateLimits,
  setupOperatorInBrowser,
  signIn,
  sql,
  totp,
  browserStorage,
} from "./support";

test.describe.configure({ mode: "serial" });

let op: Operator;

test.beforeAll(async ({ browser }) => {
  await resetRateLimits();
  const page = await browser.newPage();
  op = await setupOperatorInBrowser(page, "operations_admin");
  await page.close();
});
test.beforeEach(async () => {
  await resetRateLimits();
});

test("first-time setup shows recovery codes once and requires acknowledging them", async ({
  page,
}) => {
  const another = await setupOperatorInBrowser(page, "support");
  const toLogin = page.getByRole("button", { name: "ログインへ進む" });
  await expect(toLogin).toBeDisabled();
  await page.getByLabel("リカバリーコードを安全な場所に保管しました").check();
  await page.getByRole("link", { name: "ログインへ進む" }).click();
  await expect(page).toHaveURL(/\/login$/);
  // Nothing about the setup survives in browser storage.
  const storage = await browserStorage(page);
  for (const code of another.recoveryCodes) expect(storage).not.toContain(code);
  expect(storage).not.toContain(another.secret);
});

test("an unauthenticated visit to the console goes to sign-in", async ({ page }) => {
  await page.goto("/restaurants");
  await expect(page).toHaveURL(/\/login\?reason=expired&next=%2Frestaurants/);
});

test("password + TOTP signs in; the session cookie is HttpOnly and host-only", async ({
  page,
  context,
}) => {
  await signIn(page, op);
  await expect(page.getByRole("heading", { name: "ダッシュボード" })).toBeVisible();
  const cookie = (await context.cookies(ADMIN_URL)).find((c) => c.name === "rp_psid");
  expect(cookie?.httpOnly).toBe(true);
  expect(cookie?.sameSite).toBe("Strict");
  expect(cookie?.domain).toBe("admin.localhost"); // host-only, never sent to the restaurant app
  const storage = await browserStorage(page);
  expect(storage).not.toMatch(/csrf|rp_psid/i);
});

test("a wrong TOTP code is refused with a generic message, then the right code works", async ({
  page,
}) => {
  await page.goto("/login");
  await page.getByLabel("メールアドレス").fill(op.email);
  await page.getByLabel("パスワード").fill(op.password);
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByLabel("認証コード").fill("000000");
  await page.getByRole("button", { name: "確認", exact: true }).click();
  await expect(page.getByText("コードが正しくないか、既に使用されています。")).toBeVisible();
  await page.getByLabel("認証コード").fill(await freshCode(op));
  await page.getByRole("button", { name: "確認", exact: true }).click();
  await expect(page.getByTestId("operator-name")).toBeVisible();
});

test("a TOTP code cannot be replayed", async ({ page, browser }) => {
  const code = await freshCode(op);
  await page.goto("/login");
  await page.getByLabel("メールアドレス").fill(op.email);
  await page.getByLabel("パスワード").fill(op.password);
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByLabel("認証コード").fill(code);
  await page.getByRole("button", { name: "確認", exact: true }).click();
  await expect(page.getByTestId("operator-name")).toBeVisible();
  const other = await browser.newPage();
  await other.goto("/login");
  await other.getByLabel("メールアドレス").fill(op.email);
  await other.getByLabel("パスワード").fill(op.password);
  await other.getByRole("button", { name: "次へ" }).click();
  await other.getByLabel("認証コード").fill(code);
  await other.getByRole("button", { name: "確認", exact: true }).click();
  await expect(other.getByText("コードが正しくないか、既に使用されています。")).toBeVisible();
  await other.close();
});

test("a recovery code signs in exactly once", async ({ page }) => {
  const recovery = op.recoveryCodes[0] ?? "";
  for (const attempt of [1, 2]) {
    await page.goto("/login");
    await page.getByLabel("メールアドレス").fill(op.email);
    await page.getByLabel("パスワード").fill(op.password);
    await page.getByRole("button", { name: "次へ" }).click();
    await page.getByRole("button", { name: "リカバリーコードを使う" }).click();
    await page.getByLabel("リカバリーコード").fill(recovery);
    await page.getByRole("button", { name: "確認", exact: true }).click();
    if (attempt === 1) {
      await expect(page.getByTestId("operator-name")).toBeVisible();
      await page.getByRole("button", { name: "ログアウト" }).click();
      await expect(page).toHaveURL(/reason=signed_out/);
    } else {
      await expect(
        page.getByText("リカバリーコードが正しくないか、既に使用されています。"),
      ).toBeVisible();
    }
  }
});

test("wrong password gives a generic error; reloading the MFA step requires starting again", async ({
  page,
}) => {
  await page.goto("/login");
  await page.getByLabel("メールアドレス").fill(op.email);
  await page.getByLabel("パスワード").fill("not-the-password-000");
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(page.getByText(/メールアドレスまたはパスワードが正しくない/)).toBeVisible();
  await page.getByLabel("パスワード").fill(op.password);
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(page).toHaveURL(/\/login\/mfa/);
  await page.reload();
  await expect(page.getByText("最初からやり直してください")).toBeVisible();
  await page.getByRole("link", { name: "最初からやり直す" }).click();
  await expect(page).toHaveURL(/\/login/);
});

test("an expired session returns to sign-in and then back to the page", async ({ page }) => {
  await signIn(page, op);
  await page.goto("/audit");
  await expect(page.getByRole("heading", { name: "操作履歴" })).toBeVisible();
  await sql(
    `UPDATE app.platform_sessions SET idle_expires_at = now() - interval '1 second'
      WHERE operator_id = (SELECT id FROM app.platform_operators WHERE email = $1) AND revoked_at IS NULL`,
    [op.email],
  );
  await page.reload();
  await expect(page).toHaveURL(/\/login\?reason=expired&next=%2Faudit/);
  await expect(page.getByText("セッションの有効期限が切れました")).toBeVisible();
  await page.getByLabel("メールアドレス").fill(op.email);
  await page.getByLabel("パスワード").fill(op.password);
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByLabel("認証コード").fill(totp(op.secret, new Date(Date.now() + 30_000)));
  await page.getByRole("button", { name: "確認", exact: true }).click();
  await expect(page).toHaveURL(/\/audit$/);
});

test("logout revokes the session server-side", async ({ page, context, request }) => {
  await signIn(page, op);
  const before = (await context.cookies(ADMIN_URL)).find((c) => c.name === "rp_psid");
  expect(before).toBeDefined();
  await page.getByRole("button", { name: "ログアウト" }).click();
  await expect(page.getByText("ログアウトしました。")).toBeVisible();
  await page.goto("/");
  await expect(page).toHaveURL(/\/login\?reason=expired/);
  // Replaying the old cookie value is useless: the server revoked that session.
  const replay = await request.get(`${ADMIN_URL}/api/v1/platform/auth/me`, {
    headers: { cookie: `rp_psid=${before?.value ?? ""}` },
  });
  expect(replay.status()).toBe(401);
});

test("the platform API is not reachable on the restaurant host", async ({ request }) => {
  const res = await request.get("http://localhost:3200/api/v1/platform/auth/me");
  expect(res.status()).toBe(404);
  const spoofed = await request.get("http://localhost:4300/api/v1/platform/auth/me", {
    headers: { "X-Forwarded-Host": "admin.localhost" },
  });
  expect(spoofed.status()).toBe(404);
});

test("security headers are set on the console", async ({ request }) => {
  const res = await request.get(`${ADMIN_URL}/login`);
  const h = res.headers();
  expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(h["x-frame-options"]).toBe("DENY");
  expect(h["referrer-policy"]).toBe("no-referrer");
  expect(h["x-content-type-options"]).toBe("nosniff");
});
