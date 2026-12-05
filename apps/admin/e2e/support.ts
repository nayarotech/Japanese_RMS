/**
 * E2E helpers. Operators are created with the REAL bootstrap CLI and set up through the REAL setup page; everything
 * else goes through the browser. Direct database access is limited to (a) assertions and (b) two simulations that a
 * test cannot wait for in real time: the next 30-second TOTP window and an expired session.
 */
import { spawnSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { type Page, expect } from "@playwright/test";
import { Redis } from "ioredis";
import pg from "pg";
import { E2E_DB, RMS_URL, apiEnv, redisConnection } from "./env";

export interface Operator {
  email: string;
  password: string;
  secret: string;
  recoveryCodes: string[];
  role: "super_admin" | "operations_admin" | "support";
}

// ---------------------------------------------------------------- TOTP (RFC 6238, independent implementation)
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of text.replace(/=+$/, "").toUpperCase()) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
export function totp(secret: string, at = new Date()): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(at.getTime() / 30_000)));
  const mac = createHmac("sha1", base32Decode(secret)).update(msg).digest();
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

// ---------------------------------------------------------------- isolated E2E database / Redis
export async function sql<T extends pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const client = new pg.Client({
    host: process.env["POSTGRES_HOST"],
    port: Number(process.env["POSTGRES_PORT"] ?? 5432),
    database: E2E_DB,
    user: process.env["POSTGRES_SUPERUSER"],
    password: process.env["POSTGRES_SUPERUSER_PASSWORD"],
  });
  await client.connect();
  try {
    return (await client.query<T>(text, params)).rows;
  } finally {
    await client.end();
  }
}

/** Rate-limit counters live in the E2E Redis DB only; clearing them keeps tests independent. */
export async function resetRateLimits(): Promise<void> {
  const { url, password } = redisConnection();
  const redis = new Redis(url, { ...(password ? { password } : {}), lazyConnect: true });
  await redis.connect();
  await redis.flushdb();
  await redis.quit();
}

/** A not-yet-used code: real operators wait for the next 30-second window; tests clear the replay marker. */
export async function freshCode(op: Operator): Promise<string> {
  await sql(
    "UPDATE app.platform_operators SET mfa_last_used_step = NULL WHERE lower(email) = lower($1)",
    [op.email],
  );
  return totp(op.secret);
}

// ---------------------------------------------------------------- operators via the bootstrap CLI + setup page
export function createOperatorWithCli(role: Operator["role"]): {
  email: string;
  setupCode: string;
} {
  const email = `${role.replace("_", "-")}-${randomUUID().slice(0, 8)}@forres-e2e.example.test`;
  const result = spawnSync(
    "pnpm",
    [
      "--silent",
      "--filter",
      "@restaurant-platform/api",
      "exec",
      "tsx",
      "--conditions=development",
      "src/cli/platform-admin.ts",
      "operator:create",
      "--email",
      email,
      "--name",
      `E2E ${role}`,
      "--role",
      role,
      "--confirm-env",
      "test",
      "--allow-non-tty-secrets",
    ],
    { env: { ...apiEnv(), NODE_ENV: "test" }, input: "yes\n", encoding: "utf8", cwd: "../.." },
  );
  const setupCode = result.stdout
    .split("\n")
    .map((l) => l.trim())
    .find((l) => /^[A-Za-z0-9_-]{43}$/.test(l));
  if (result.status !== 0 || !setupCode)
    throw new Error(`operator:create failed (${String(result.status)}): ${result.stderr}`);
  return { email, setupCode };
}

export const OPERATOR_PASSWORD = "e2e-operator-password-42";

/** Completes the one-time setup in the browser and returns the credentials shown on screen. */
export async function setupOperatorInBrowser(
  page: Page,
  role: Operator["role"],
): Promise<Operator> {
  const { email, setupCode } = createOperatorWithCli(role);
  await page.goto("about:blank"); // a fresh load, as when the operator opens the link
  await page.goto(`/setup#${setupCode}`);
  await expect(page).toHaveURL(/\/setup$/); // the code is removed from the address bar
  await page.getByRole("button", { name: "開始" }).click();
  const secret = (await page.getByTestId("totp-secret").textContent())?.trim() ?? "";
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  await expect(page.getByRole("img", { name: "認証アプリ登録用の QR コード" })).toBeVisible();
  await page.getByLabel("パスワード", { exact: false }).first().fill(OPERATOR_PASSWORD);
  await page.getByLabel("パスワード（確認）").fill(OPERATOR_PASSWORD);
  await page.getByLabel("認証アプリに表示された6桁コード").fill(totp(secret));
  await page.getByRole("button", { name: "設定を完了する" }).click();
  const items = page.getByTestId("recovery-codes").locator("li");
  await expect(items).toHaveCount(10);
  const codes = (await items.allTextContents()).map((c) => c.trim());
  expect(codes).toHaveLength(10);
  return { email, password: OPERATOR_PASSWORD, secret, recoveryCodes: codes, role };
}

/** Password step, then TOTP step, through the UI. */
export async function signIn(page: Page, op: Operator, next = "/"): Promise<void> {
  await page.goto(next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("メールアドレス").fill(op.email);
  await page.getByLabel("パスワード").fill(op.password);
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(page).toHaveURL(/\/login\/mfa/);
  await page.getByLabel("認証コード").fill(await freshCode(op));
  await page.getByRole("button", { name: "確認", exact: true }).click();
  await expect(page.getByRole("button", { name: "ログアウト" })).toBeVisible();
}

/** Makes the last step-up older than the server's 10-minute window. */
export async function expireStepUp(op: Operator): Promise<void> {
  await sql(
    `UPDATE app.platform_sessions SET reauth_at = now() - interval '11 minutes'
      WHERE operator_id = (SELECT id FROM app.platform_operators WHERE lower(email) = lower($1))`,
    [op.email],
  );
}

/** Answers the step-up dialog (password + a fresh TOTP code). */
export async function completeStepUp(page: Page, op: Operator): Promise<void> {
  const dialog = page.getByRole("dialog", { name: "本人確認" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("パスワード").fill(op.password);
  await dialog.getByLabel("認証アプリの6桁コード").fill(await freshCode(op));
  await dialog.getByRole("button", { name: "確認して続行" }).click();
  await expect(dialog).toBeHidden();
}

export interface CreatedRestaurant {
  name: string;
  ownerEmail: string;
  activationUrl: string;
  tenantId: string;
}

/** Fills and submits the create-restaurant wizard. */
export async function fillWizard(
  page: Page,
  input: { name: string; ownerEmail: string; plan?: "basic" | "standard" },
) {
  await page.goto("/restaurants/new");
  await page.getByLabel("店舗名（表示名）").fill(input.name);
  await page.getByLabel("法人名・屋号").fill(`株式会社 ${input.name}`);
  await page.getByLabel("担当者名").fill("山田 太郎");
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByLabel("拠点名").fill("本店");
  await page.getByLabel("住所").fill("東京都渋谷区1-2-3");
  await page.getByRole("button", { name: "次へ" }).click();
  if (input.plan === "standard") await page.getByRole("radio", { name: /Standard/ }).check();
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByLabel("オーナーのメールアドレス").fill(input.ownerEmail);
  await page.getByLabel("オーナー名").fill("店主");
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(page.getByRole("heading", { name: "確認" })).toBeVisible();
}

export function uniqueName(prefix: string): string {
  return `${prefix} ${randomUUID().slice(0, 6)}`;
}

/** Everything the page keeps in Web Storage (secrets must never appear here). */
export async function browserStorage(page: Page): Promise<string> {
  return page.evaluate(() =>
    JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]),
  );
}

// ---------------------------------------------------------------- restaurant app (RMS) helpers

/** Activates a NEW account from a one-time invitation link (the token leaves the address bar on load). */
export async function activateNew(page: Page, url: string, password: string): Promise<void> {
  await page.goto("about:blank");
  await page.goto(url);
  await expect(page).toHaveURL(`${RMS_URL}/invite`);
  await page.getByLabel("パスワードを設定").fill(password);
  await page.getByLabel("パスワード（確認）").fill(password);
  await page.getByRole("button", { name: "有効化する" }).click();
  await expect(
    page.getByText("アカウントの準備ができました。ログインしてください。"),
  ).toBeVisible();
}

/** Signs in to the RMS; `branch` answers the branch chooser of a multi-branch account. */
export async function rmsLogin(
  page: Page,
  email: string,
  password: string,
  branch?: string,
): Promise<void> {
  await page.goto(`${RMS_URL}/login`);
  await page.getByLabel("メールアドレス").fill(email);
  await page.getByLabel("パスワード").fill(password);
  await page.getByRole("button", { name: "ログイン" }).click();
  if (branch) {
    await expect(page.getByRole("heading", { name: "店舗を選択" })).toBeVisible();
    await page.getByRole("button", { name: new RegExp(branch) }).click();
  }
}

/** Invites staff through スタッフ管理's guided form and returns the one-time link shown on screen. */
export async function inviteStaff(
  page: Page,
  email: string,
  name: string,
  roleLabel: string,
): Promise<string> {
  await page.getByRole("button", { name: "+ スタッフを招待" }).click();
  const dialog = page.getByRole("dialog", { name: "スタッフを招待" });
  await dialog.getByLabel("メールアドレス").fill(email);
  await dialog.getByLabel("名前（任意）").fill(name);
  await dialog.getByLabel("役割").selectOption({ label: roleLabel });
  await dialog.getByRole("button", { name: "確認へ" }).click();
  await expect(dialog.getByText("招待内容の確認")).toBeVisible();
  await expect(dialog.getByText(email)).toBeVisible();
  await dialog.getByRole("button", { name: "招待を作成" }).click();
  const link = await dialog.getByTestId("one-time-link").getByRole("textbox").inputValue();
  expect(link).toMatch(/\/invite#[A-Za-z0-9_-]{43}$/);
  await dialog.getByRole("button", { name: "コピー" }).click();
  await expect(dialog.getByRole("button", { name: "コピーしました" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
  // Nothing secret is kept in Web Storage.
  const stored = await page.evaluate(() =>
    JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]),
  );
  expect(stored).not.toContain(link.split("#")[1]);
  await dialog.getByRole("button", { name: "完了" }).click();
  return link;
}

/** Calls the RMS API from a signed-in page exactly like the app does (session cookie + CSRF token). */
export async function rmsApi(
  page: Page,
  method: string,
  path: string,
  body?: object,
): Promise<{ status: number; body: Record<string, unknown> }> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const me = (await (await fetch("/api/v1/auth/me")).json()) as { csrfToken: string };
      const res = await fetch(`/api/v1${path}`, {
        method,
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": me.csrfToken,
          ...(method === "POST" ? { "Idempotency-Key": crypto.randomUUID() } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return {
        status: res.status,
        body: ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown>,
      };
    },
    { method, path, body },
  );
}
