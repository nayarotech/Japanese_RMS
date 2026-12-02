/**
 * Platform-operator test helpers. Operators are created exactly as in production: the bootstrap service (migrator)
 * issues a setup link, the operator completes setup over HTTP (password + TOTP), then signs in (password, TOTP).
 */
import { randomUUID } from "node:crypto";
import request from "supertest";
import {
  createBrand,
  createOperator,
} from "../../src/modules/platform-admin/application/operators.js";
import type { PlatformRole } from "../../src/modules/platform-admin/domain/permissions.js";
import { totpAt } from "../../src/modules/platform-admin/security/totp.js";
import { ADMIN_HOST, ADMIN_ORIGIN, type Harness } from "./harness.js";

export const OPERATOR_PASSWORD = "operator-test-password-42";

export interface TestOperator {
  id: string;
  email: string;
  role: PlatformRole;
  password: string;
  secret: string;
  recoveryCodes: string[];
}

export const cliActor = () => ({
  kind: "cli" as const,
  label: "cli:test",
  requestId: `cli-${randomUUID()}`,
});

/** Request on the admin host with the admin Origin (what the future admin UI will send). */
export function adminRequest(h: Harness) {
  const base = (r: request.Test) => r.set("Host", ADMIN_HOST).set("Origin", ADMIN_ORIGIN);
  return {
    get: (p: string) => base(request(h.app).get(`/api/v1/platform${p}`)),
    post: (p: string) => base(request(h.app).post(`/api/v1/platform${p}`)),
    patch: (p: string) => base(request(h.app).patch(`/api/v1/platform${p}`)),
    del: (p: string) => base(request(h.app).delete(`/api/v1/platform${p}`)),
  };
}

/**
 * A TOTP code that has not been used yet. Real operators wait for the next 30-second window after each use; tests
 * simulate that by clearing the replay marker (the replay protection itself is tested explicitly).
 */
export async function freshCode(h: Harness, op: TestOperator): Promise<string> {
  await h.migratorDb
    .updateTable("platform_operators")
    .set({ mfa_last_used_step: null })
    .where("id", "=", op.id)
    .execute();
  return totpAt(op.secret, new Date());
}

export async function setupOperator(
  h: Harness,
  role: PlatformRole,
  email = `${role}-${randomUUID().slice(0, 8)}@forres.example.test`,
): Promise<TestOperator> {
  const created = await createOperator(
    h.migratorDb,
    { email, displayName: `Test ${role}`, role },
    cliActor(),
  );
  const api = adminRequest(h);
  const begin = await api.post("/auth/setup/begin").send({ token: created.setupToken });
  if (begin.status !== 200)
    throw new Error(`setup begin ${begin.status} ${JSON.stringify(begin.body)}`);
  const secret = (begin.body as { totp: { secret: string } }).totp.secret;
  const complete = await api.post("/auth/setup/complete").send({
    token: created.setupToken,
    password: OPERATOR_PASSWORD,
    code: totpAt(secret, new Date()),
  });
  if (complete.status !== 200)
    throw new Error(`setup complete ${complete.status} ${JSON.stringify(complete.body)}`);
  return {
    id: created.operatorId,
    email,
    role,
    password: OPERATOR_PASSWORD,
    secret,
    recoveryCodes: (complete.body as { recoveryCodes: string[] }).recoveryCodes,
  };
}

export interface OperatorClient {
  cookie: string;
  csrf: string;
  me: { operator: { id: string; role: string }; permissions: string[] };
  get(p: string): request.Test;
  post(p: string, body?: object, headers?: Record<string, string>): request.Test;
  patch(p: string, body?: object): request.Test;
  del(p: string): request.Test;
}

export function cookieFrom(res: request.Response): string {
  const set = res.headers["set-cookie"] as unknown as string[] | undefined;
  const c = set?.find((x) => x.startsWith("rp_psid="))?.split(";")[0];
  if (!c) throw new Error(`no platform cookie (status ${res.status}): ${JSON.stringify(res.body)}`);
  return c;
}

export function clientFor(h: Harness, cookie: string, csrf: string): Omit<OperatorClient, "me"> {
  const api = adminRequest(h);
  return {
    cookie,
    csrf,
    get: (p) => api.get(p).set("Cookie", cookie),
    post: (p, body = {}, headers = {}) =>
      api.post(p).set("Cookie", cookie).set("X-CSRF-Token", csrf).set(headers).send(body),
    patch: (p, body = {}) =>
      api.patch(p).set("Cookie", cookie).set("X-CSRF-Token", csrf).send(body),
    del: (p) => api.del(p).set("Cookie", cookie).set("X-CSRF-Token", csrf),
  };
}

/** Full sign-in: password step (pending session), then TOTP; returns a verified operator client. */
export async function signInOperator(h: Harness, op: TestOperator): Promise<OperatorClient> {
  const api = adminRequest(h);
  const login = await api.post("/auth/login").send({ email: op.email, password: op.password });
  if (login.status !== 200) throw new Error(`login ${login.status} ${JSON.stringify(login.body)}`);
  const pendingCookie = cookieFrom(login);
  const csrf = (login.body as { csrfToken: string }).csrfToken;
  const mfa = await api
    .post("/auth/mfa")
    .set("Cookie", pendingCookie)
    .set("X-CSRF-Token", csrf)
    .send({ code: await freshCode(h, op) });
  if (mfa.status !== 200) throw new Error(`mfa ${mfa.status} ${JSON.stringify(mfa.body)}`);
  const cookie = cookieFrom(mfa);
  return { ...clientFor(h, cookie, csrf), me: mfa.body as OperatorClient["me"] };
}

/** Step-up (password + TOTP) for sensitive actions. */
export async function reauth(h: Harness, op: TestOperator, client: OperatorClient): Promise<void> {
  const res = await client.post("/auth/reauth", {
    password: op.password,
    code: await freshCode(h, op),
  });
  if (res.status !== 200) throw new Error(`reauth ${res.status} ${JSON.stringify(res.body)}`);
}

/** A valid provisioning body. */
export function restaurantInput(
  brandId: string,
  over: { planCode?: string; ownerEmail?: string; name?: string } = {},
) {
  const suffix = randomUUID().slice(0, 8);
  return {
    brandId,
    restaurant: {
      name: over.name ?? `テスト食堂 ${suffix}`,
      legalName: `株式会社テスト ${suffix}`,
      contactName: "山田 太郎",
      contactEmail: `contact-${suffix}@restaurant.example.test`,
    },
    branch: { name: "本店", address: "東京都渋谷区1-2-3", timeZone: "Asia/Tokyo" },
    subscription: { planCode: over.planCode ?? "basic" },
    owner: {
      email: over.ownerEmail ?? `owner-${suffix}@restaurant.example.test`,
      displayName: "オーナー",
    },
  };
}

/** The platform brand, created through the bootstrap service (brand:create). */
export async function createPlatformBrand(h: Harness): Promise<string> {
  const { brandId } = await createBrand(
    h.migratorDb,
    { displayName: "Platform Brand", shortMark: "飲", primaryColor: "#db020e", hosts: [] },
    cliActor(),
  );
  return brandId;
}

/** The fragment token of a one-time link (activation / reset). */
export function tokenOf(link: string): string {
  const token = link.split("#")[1];
  if (!token) throw new Error(`no token in ${link}`);
  return token;
}
