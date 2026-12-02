# Phase 2B — FORRES Platform Admin Dashboard

**Date:** 2026-12-02 · **Builds on:** [Phase 1](phase-1-foundation.md), [Phase 2A](phase-2a-platform-foundation.md)
(committed as `f64e72f`), and the [audit](../production-readiness/README.md). All of these documents are unchanged.
**State:** implemented and verified locally. **Not committed, not deployed.**

## 1. Executive summary

FORRES now has a working, Japanese-first operations console. It is a separate Next.js app, `apps/admin`, intended
for `admin.insyokuten.jp`.

Routine restaurant management no longer needs the terminal. The console covers:

- **Sign-in:** password + mandatory TOTP or recovery code, and first-time operator setup.
- **Overview:** a dashboard of real counts, and a searchable, paginated restaurant list.
- **Onboarding:** a guided create-restaurant wizard with safe retries, and one-time activation links with copy.
- **Restaurant management:**
  - restaurant detail and profile editing
  - adding branches
  - plan changes and branch-subscription suspension
  - owner invitations and owner password-reset links
  - restaurant-scoped owner disable/enable
  - restaurant suspension and reactivation
- **Oversight:** an audit-history viewer, step-up re-authentication, and sign-out.

Only the creation of the very first super admin (and the platform brand) remains a controlled CLI operation, as
specified.

The backend gained the APIs that Phase 2A listed as missing:

- dashboard aggregates
- paginated and filtered lists
- profile edits with optimistic concurrency
- restaurant-scoped owner access
- branch-subscription suspension
- an invitation list and a brand list

Each new API has integration, security and RBAC tests. **A real browser E2E suite (Playwright, Chromium) exists
for the first time.** All 29 scenarios pass, and the suite ran three times in a row against an isolated stack.

| Metric                           | Phase 2A | Phase 2B                            |
| -------------------------------- | -------- | ----------------------------------- |
| API tests                        | 589      | **628** (all passing)               |
| Browser E2E tests                | 0        | **29** (all passing, real Chromium) |
| Migrations                       | 10       | 11                                  |
| Production dependency advisories | 0        | 0                                   |

**All 20 acceptance criteria are met** ([§7](#7-acceptance-criteria)). Two of them rely on mechanisms whose
_business timing_ is still FORRES's decision (Q10): suspension and branch-subscription suspension. They are marked
as such.

## 2. Features, screens and routes

All screens are Japanese by default with an English toggle. The layout is responsive (a sidebar on desktop and a
drawer on phones), and every page has loading, empty, error and success states.

| Route                   | Screen (JA)          | Content                                                                                                                                                                                                                                                                                                              |
| ----------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/login` → `/login/mfa` | ログイン / 2段階認証 | Step 1: email + password. Step 2: TOTP or recovery code. Generic errors; "start again" when the pending step expired or reached its attempt limit; safe `next` redirect (relative paths only)                                                                                                                        |
| `/setup`                | 初期設定             | Redeems the one-time code from the CLI (from the URL fragment or pasted). Then: QR + manual key, password, TOTP proof. The 10 recovery codes are shown once and must be acknowledged                                                                                                                                 |
| `/`                     | ダッシュボード       | Count tiles with their definitions, and recent operator activity. No revenue, sales or growth figures exist or are shown                                                                                                                                                                                             |
| `/restaurants`          | 店舗管理             | Server-side search (name, legal name, owner email, exact ID), status/plan filters, 4 sort orders and pagination. Filter state is kept in the URL                                                                                                                                                                     |
| `/restaurants/new`      | 店舗の新規作成       | 4-step wizard + review. Basic/Standard only, active/trial, optional dates and notes. One idempotency key per payload. The one-time link is shown with copy                                                                                                                                                           |
| `/restaurants/[id]`     | 店舗詳細             | Tabs: 概要 (profile view/edit), 店舗・契約 (branches, plan, effective features, subscription history, plan change, subscription suspend/resume, add branch), アカウント・招待 (owners, reset link, disable/enable, invitations, revoke/reissue, new invitation), 操作履歴. Header: suspend/reactivate the restaurant |
| `/invitations`          | 招待・アカウント     | Invitations across restaurants: status filter, search, pagination, revoke, reissue                                                                                                                                                                                                                                   |
| `/audit`                | 操作履歴             | Filters: date range (JST), operator email, action group, outcome, restaurant ID. Pagination; before/after details. No edit or delete controls exist                                                                                                                                                                  |
| `/plans`                | 契約・プラン         | Read-only plan catalogue and features. Premium is stated as not offered                                                                                                                                                                                                                                              |

There is no "Settings" section, because no settings functions exist yet. No operator-management controls are shown,
because the operator-management API does not exist.

**Dashboard metric definitions.** All are counts over existing rows; the platform role cannot read orders or payments.

| Metric                                                              | Definition                                                                                                                                                                          |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 登録店舗数 (total)                                                  | All tenants: active + suspended + closed                                                                                                                                            |
| 稼働中 / 停止中                                                     | `tenants.status = active` / `suspended`. A suspended restaurant does **not** count as active                                                                                        |
| 拠点数                                                              | All `locations`                                                                                                                                                                     |
| Basic / Standard プラン                                             | Branches whose _current_ subscription is on that plan. "Current" = the single row per branch with status trial, active, past_due or suspended. Suspended subscriptions are included |
| 契約停止中の拠点                                                    | Current subscriptions with status `suspended`; the restaurant itself is still active                                                                                                |
| トライアル中 / 30日以内に終了 / 終了日を過ぎた契約 / 契約なしの拠点 | Current subscriptions that are trial / ending within 30 days / past `ends_at` (entitlements denied); branches with no current row                                                   |
| 未承諾の招待 / 期限切れの招待                                       | Not accepted, not revoked, and not expired / expired                                                                                                                                |
| 最近の操作                                                          | The 10 latest platform audit events                                                                                                                                                 |

## 3. Backend APIs added or changed

All are under `/api/v1/platform`, with the same host gate, cookie, CSRF/Origin, rate limit, permission checks and
audit trail as Phase 2A.

| Method & path                                                | Permission                       | Notes                                                                                                                                                                                                                            |
| ------------------------------------------------------------ | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /dashboard`                                             | `platform.view`                  | Aggregates (§2). Bounded queries; the activity list is limited to 10                                                                                                                                                             |
| `GET /restaurants` _(changed)_                               | `platform.view`                  | Adds `plan`, `sort`, `page` and `pageSize` (≤ 100) plus `total`, and owner/invitation state per restaurant. Search also covers owner and invited emails and the exact ID. The `restaurants` key is unchanged                     |
| `GET /audit` _(changed)_                                     | `platform.view`                  | Filters: `tenantId`, `operator` (email substring), `action` (prefix, `[a-z_.]`), `outcome`, `from`, `to`; `page`/`pageSize`; `hasMore`. Returns operator and restaurant names. **IP addresses and user agents are not returned** |
| `GET /invitations`                                           | `platform.view`                  | Cross-restaurant list with status/search/pagination. Never tokens                                                                                                                                                                |
| `GET /brands`                                                | `platform.view`                  | id, name and mark only (the wizard needs `brandId` when several brands exist)                                                                                                                                                    |
| `PATCH /restaurants/:id`                                     | `restaurants.edit`               | Display name, legal name, contact fields, notes. `version` is required: a mismatch returns 409 `version_conflict` with `currentVersion`. Only changed fields are written and audited                                             |
| `POST /restaurants/:id/accounts/:userId/disable` · `/enable` | `accounts.manage` + step-up      | **Restaurant-scoped** ([§5](#5-database-changes)). Revokes that person's sessions at this restaurant and drops their sockets. Idempotent (`changed: false`). Only for people who own this restaurant                             |
| `POST /subscriptions/:id/suspend` · `/reactivate`            | `subscriptions.manage` + step-up | Branch only. Reactivation restores the previous status (a trial stays a trial). Reason required and audited                                                                                                                      |
| `GET /restaurants/:id` _(changed)_                           | `platform.view`                  | Owner rows add `accessStatus`/`disabledReason`; subscriptions add `note`, `suspendedAt` and `suspendedReason`                                                                                                                    |

Restaurant side (`apps/api/src/modules/identity/application/sessions.ts`):

- Login and per-request authentication now ignore disabled memberships.
- Because sockets revalidate through the same function, they are covered too.

## 4. Security controls and permission enforcement

**Architecture: browser → admin host → API.**

- **Same origin.** The console calls `/api/v1/platform/*` on its own origin. A route handler in the admin app
  ([route.ts](../../apps/admin/src/app/api/v1/platform/%5B...path%5D/route.ts)) bridges to the API:
  - It reaches **only** the platform prefix, and re-encodes each path segment.
  - It forwards an allow-list of headers: Cookie, Origin, X-CSRF-Token, Idempotency-Key, Content-Type, UA and the
    load balancer's X-Forwarded-For.
  - It sets `Host` to the **configured** `PLATFORM_PUBLIC_HOST`, never the client's Host or `X-Forwarded-Host`.
  - It caps request bodies.

  The API's own host gate, Origin allow-list and session-bound CSRF still apply unchanged.

- **Secrets never reach the browser or the admin container.** The admin container is never given database
  credentials, `PLATFORM_MFA_KEY` or any other secret; it only knows the internal API URL and the public host name.
- **Cookie scope.** `rp_psid` / `__Host-rp_psid` is HttpOnly, SameSite=Strict and host-only on the admin host. It is
  never sent to the restaurant app; the E2E suite asserts the cookie domain.
- **No tokens in storage.** The CSRF token lives in memory only. No session or CSRF data, activation links or
  recovery codes are written to localStorage or sessionStorage; the E2E suite inspects storage. One-time links live in
  component state and disappear when the operator leaves the page. Setup codes in the URL fragment are removed from
  the address bar immediately.
- **Response headers:**
  - CSP: `default-src 'self'`, `frame-ancestors 'none'`, `connect-src 'self'`, `img-src 'self' data:`, `form-action 'self'`.
  - `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `nosniff`, a restrictive `Permissions-Policy`,
    COOP, and `X-Robots-Tag: noindex`.
  - All asserted in E2E.
- **XSS.** Restaurant-provided values are rendered as text by React; there is no `dangerouslySetInnerHTML`
  anywhere. The E2E suite saves `<script>…</script>` as notes and checks that it is shown literally.
- **Step-up.** When the server answers `reauth_required`, a dialog asks for password + TOTP, calls `/auth/reauth`,
  then repeats the **same** request once (same body, same idempotency key). The 10-minute server window is unchanged.
- **Session expiry and revocation.** Any 401 `unauthenticated` / `mfa_required` returns to `/login?reason=expired`
  with a safe `next`. Wrong-password or wrong-code 401s stay in the form.
- **Permissions.** The UI hides controls by permission for clarity only; **the API is authoritative.**
  - The RBAC matrix now covers **19 routes × 3 roles** (57 cells, plus 7 policy and denial checks; 64 tests in total).
  - E2E confirms that a Support operator calling the suspend API directly from the browser gets 403.

**A real bug found by browser testing and fixed:** a visually-hidden table header escaped its scroll container and
made the audit page 314 px wider than a phone screen. Table wrappers are now positioned containers.

## 5. Database changes

**Migration `2026120301_platform_operations`** (forward-only):

| Change                                                                                                              | Why                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `location_memberships.status` (`active`/`disabled`), `disabled_at`, `disabled_reason`; CHECK (status ⇔ disabled_at) | `users` are global: one person can own several restaurants. Disabling the user would lock them out of all of them. Access to **one** restaurant is its memberships, so FORRES's disable/enable acts there |
| `subscriptions.suspended_at`, `suspended_reason`, `status_before_suspension`                                        | A branch suspension can be explained and reversed exactly (a trial stays a trial)                                                                                                                         |
| `GRANT UPDATE (status, disabled_at, disabled_reason) ON location_memberships TO rp_platform`                        | Column-level only. The platform role still cannot insert or delete memberships, read password hashes, or touch orders, payments or contacts                                                               |

Subscription history is preserved: a suspension changes only the status of the current row, and the change is in
the audit trail (before/after and reason). Plan changes still create a new row.

## 6. Browser E2E results

**Setup.** Playwright 1.65.1 with Chromium 1255.

- That version is 18 days old, so it passes the 14-day release-age policy unchanged.
- The browser binary was already cached, so nothing was downloaded.
- Run with `pnpm --filter @restaurant-platform/admin test:e2e`.

**Isolated stack.** It never touches the developer's servers or data:

- **API on :4300.** Started by [start-api.ts](../../apps/api/test/e2e-support/start-api.ts), which refuses unless
  `APP_ENV=test`, the database is `*_e2e` and the host is loopback. It uses database `restaurant_platform_e2e`
  (recreated each run), Redis DB 13 and a fresh MFA key per run.
- **Restaurant app on :3200.** Built into `apps/web/.next-e2e`, so it doesn't disturb a running `next dev`.
- **Admin on `http://admin.localhost:3100`.** It is reached by a different host from the restaurant app, as in
  production.

**Real paths.** Operators are created with the **real bootstrap CLI** and set up through the **real setup page**.
Everything else is done in the browser. Direct database access is limited to assertions plus two simulations:

- clearing the TOTP replay marker (a test cannot wait 30 seconds for the next window)
- an expired session or step-up window

**Results: 29 / 29 passed on three consecutive full runs (about 26 s each).**

| Spec                  | Tests | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `01-auth`             | 11    | setup + recovery codes once; redirect when unauthenticated; password + TOTP; HttpOnly/Strict/host-only cookie; wrong code; replayed code refused; recovery code single use; wrong password; MFA restart after reload; session expiry → sign-in → back to the page; logout revokes server-side (old cookie replay → 401); platform API absent on the restaurant host and with a spoofed `X-Forwarded-Host`; security headers                                                                     |
| `02-restaurants`      | 10    | dashboard equals the DB; wizard → one-time link → clipboard copy → nothing in storage, token stored only as a hash; **dropped response then retry → exactly one restaurant**; list search/filter/sort/pagination; profile edit + XSS rendering; add branch with invitation; **plan change with step-up** and history; **branch-subscription suspension isolated to that branch**; **restaurant suspend/reactivate** with type-to-confirm + step-up; audit history and filters, no edit controls |
| `03-owner-onboarding` | 4     | **owner opens the link in the restaurant app, sets a password and signs in to the existing RMS (table map)**; link single use; reset link → new password → the owner's other browser is signed out; owner disable (step-up) blocks login at that restaurant, re-enable restores it                                                                                                                                                                                                              |
| `04-permissions`      | 3     | Support: no provisioning, suspend, plan, edit or reset controls; invitations allowed; direct API call refused (403)                                                                                                                                                                                                                                                                                                                                                                             |
| `05-responsive`       | 1     | 390×844: sign-in, dashboard, restaurants, audit, invitations with no horizontal page scroll; the drawer navigation works                                                                                                                                                                                                                                                                                                                                                                        |

The first runs found and fixed real problems: the audit-page overflow (§4) and an E2E build race with the
developer's running `next dev` (§9). The remaining first-run failures were test locator or timing mistakes.

## 7. Acceptance criteria

| #   | Criterion                                           | Status          | Evidence                                                                                |
| --- | --------------------------------------------------- | --------------- | --------------------------------------------------------------------------------------- |
| 1   | Admin UI independently buildable                    | ✓               | `apps/admin` builds on its own; [admin.Dockerfile](../../infra/docker/admin.Dockerfile) |
| 2   | Login + MFA in a browser                            | ✓               | E2E `01-auth`                                                                           |
| 3   | Secure sessions, logout, step-up                    | ✓               | E2E expiry/logout/step-up; cookie assertions                                            |
| 4   | Dashboard data from the backend                     | ✓               | E2E compares tiles to DB counts                                                         |
| 5   | Practical search and navigation                     | ✓               | Server-side search, filters, sort, pagination (API + E2E)                               |
| 6   | Create a restaurant from the UI                     | ✓               | E2E wizard                                                                              |
| 7   | Idempotency prevents duplicates                     | ✓               | E2E dropped-response retry; API concurrency tests                                       |
| 8   | Invitation safely copied and redeemed               | ✓               | E2E copy + redemption; token hash-only                                                  |
| 9   | Owner activates and logs in to the RMS              | ✓               | E2E `03-owner-onboarding`                                                               |
| 10  | Add branches, manage plans                          | ✓               | E2E + API                                                                               |
| 11  | Account actions respect permissions                 | ✓               | RBAC matrix; E2E Support                                                                |
| 12  | Restaurant suspension/reactivation                  | ✓ _(mechanism)_ | E2E + API. Immediate only; timing policy is Q10                                         |
| 13  | Subscription controls don't affect other branches   | ✓ _(mechanism)_ | E2E + API isolation tests. Grace period is Q10                                          |
| 14  | Audit history accessible                            | ✓               | `/audit`, restaurant history tab, filters                                               |
| 15  | Role-limited operators cannot do prohibited actions | ✓               | 64 RBAC tests; E2E direct API attempt → 403                                             |
| 16  | Platform/staff auth isolated                        | ✓               | Phase 2A tests + E2E cookie domain and restaurant-host 404                              |
| 17  | POS and restaurant functionality preserved          | ✓               | All pre-existing API suites pass; restaurant UI unchanged                               |
| 18  | Builds and security tests pass                      | ✓               | §8                                                                                      |
| 19  | Real browser E2E execute and pass                   | ✓               | §6                                                                                      |
| 20  | Limitations and decisions documented                | ✓               | §9–§11                                                                                  |

## 8. Full automated test results

All run locally against PostgreSQL 18 and Redis 8.

| Check                             | Result                                                                                                                                                                                         |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Baseline before changes           | API 589 / 589 (Phase 2A committed state)                                                                                                                                                       |
| `pnpm test`                       | **API 628 / 628 (37 files)**, marketing 13 / 13                                                                                                                                                |
| New API tests                     | 39: `admin-operations` 15, RBAC matrix +24 (now 64)                                                                                                                                            |
| Regression suites                 | Tenant isolation, branch isolation, POS/dine-in, QR, kitchen, Floor, checkout, entitlements, menu scheduling, online ordering, WebSocket, Redis outage, all Phase 2A platform suites: all pass |
| Browser E2E (`test:e2e`)          | **29 / 29**, three consecutive runs                                                                                                                                                            |
| `pnpm typecheck`                  | Pass (7 packages incl. `apps/admin`)                                                                                                                                                           |
| `pnpm lint` / `pnpm format:check` | Pass                                                                                                                                                                                           |
| i18n parity                       | web 782 keys; **admin 415 keys** (ja = en)                                                                                                                                                     |
| `pnpm build`                      | Pass: contracts, config, admin, marketing, api, web, worker                                                                                                                                    |
| `pnpm audit --prod`               | **No known vulnerabilities**                                                                                                                                                                   |
| `pnpm audit` (incl. dev)          | 1 critical + 2 moderate, **dev-only** (eslint → `cross-spawn`, `minimatch`), unchanged. The release-age policy was **not** changed                                                             |

**New dev dependencies.** Only `@playwright/test`, `playwright` and `playwright-core` 1.65.1 are new packages. `pg`,
`ioredis` and the `@types/*` packages for the E2E helpers reuse versions already in the lockfile. The admin app's
runtime dependencies are the same versions the web app already uses.

## 9. Deployment assumptions

- **Hosts:**
  - `admin.insyokuten.jp` → admin container (`PORT=3100`) for pages.
  - `/api/v1/platform/*` on that host → the API. Preferred: the load balancer routes it straight to the API with
    `Host` preserved, as the reference nginx does. Alternatively it goes through the admin app's bridge, configured
    with `PLATFORM_API_INTERNAL_URL` and `PLATFORM_PUBLIC_HOST=admin.insyokuten.jp`.
  - The restaurant app stays on `app.insyokuten.jp`.
- **API configuration:**
  - `PLATFORM_ADMIN_ENABLED=true`
  - `PLATFORM_ADMIN_HOSTS=admin.insyokuten.jp`
  - `PLATFORM_ADMIN_ORIGINS=https://admin.insyokuten.jp`
  - `PLATFORM_MFA_KEY` and `DATABASE_PLATFORM_PASSWORD` from the secret manager
- **Load balancer:**
  - Append (not trust) `X-Forwarded-For`; the API ignores `X-Forwarded-Host` for the host gate.
  - Do not expose the API directly to the internet.
  - Optionally restrict the admin host to office IPs or VPN (Q11).
- **TLS everywhere.** The Secure `__Host-` cookie requires HTTPS.
- **CI.** The E2E suite needs PostgreSQL, Redis and a Playwright browser, so it is **not yet wired into CI**. CI does
  now run the admin i18n check.
- **E2E side effect.** Next.js rewrites `apps/web/next-env.d.ts` on every build, including the isolated E2E build.
  Restore it with `git checkout -- apps/web/next-env.d.ts` after running E2E locally. This is Next.js behaviour, not
  a code change.

## 10. Unresolved FORRES decisions

| #   | Decision                                                                                      | Affects                                                                                                           |
| --- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Q10 | Suspend immediately or at business-day close; grace period for subscription suspension/expiry | Today: immediate (restaurant and branch). Scheduled options can reuse the same primitives                         |
| Q8  | Copy-link delivery vs system email                                                            | Console marks copy-link as the pilot procedure                                                                    |
| Q11 | Which staff get which operator role; IP/VPN restriction of the admin host                     | Operator creation (CLI); load balancer                                                                            |
| Q12 | Plan matrix confirmation; Premium contents                                                    | Premium shown as not offered                                                                                      |
| —   | FORRES branding for the console (logo, colours, product name)                                 | Temporary neutral tokens in one file (`apps/admin/src/app/globals.css`); product name text in the i18n catalogues |
| —   | Japanese copy review of the console                                                           | Catalogue marked "draft, pending partner review"                                                                  |
| —   | Required restaurant fields (legal name / contact mandatory?)                                  | Currently optional                                                                                                |
| Q9  | Hosting                                                                                       | Deployment of all of the above                                                                                    |

## 11. Known limitations

- **Missing operator features.**
  - Operators are created and reset only with the CLI. There is no operator-management API or screen.
  - There is no entitlement-override editor and no "close restaurant" action.
  - Branch details (name, address, phone) cannot be edited after creation; only the restaurant profile can.
- **Wizard time zones.** The wizard offers only `Asia/Tokyo`; the API accepts any IANA zone.
- **Audit filters.** The audit page filters by operator email text, because there is no operator list endpoint by
  design.
- **Session expiry is server-driven.** The console has no idle countdown; the next request after expiry returns to
  sign-in.
- **CSP.** It allows `'unsafe-inline'` scripts, which Next.js hydration needs. A nonce-based CSP is a later
  hardening step.
- **Copy-link workflow.** Whoever issues a link could use it; every issuance is audited. Email delivery (Q8)
  removes this risk.
- **Lost link after a retry.** If the first response to a create request is lost, the retry correctly returns the
  same restaurant, but the activation link is gone by design (never stored). The console guides the operator to
  reissue it.
- **Branch suspension in the RMS.** Staff of a branch with a suspended subscription can still sign in. The RMS then
  shows its existing "feature not in plan" errors; no dedicated "subscription suspended" screen was added to the
  restaurant UI (out of scope).
- **Rate limiting through the bridge.** Per-IP limits see the real client only when the load balancer supplies
  `X-Forwarded-For`; through the bridge without it, all operators share one IP.
- **Browsers.** E2E covers Chromium only; Safari, Firefox and assistive technology were not tested.

## 12. Remaining production blockers

These are carried from the audit and Phase 2A, and are not addressed in this phase:

- **Infrastructure:** hosting, TLS, DNS, managed PostgreSQL/Redis, secret manager, backups and restore drill,
  monitoring and alerts (B-09, Q9).
- **Restaurant-side features:**
  - staff management for owners (B-05)
  - restaurant settings (B-06)
  - daily close and settled-bill void (B-07)
- **Compliance:** tax and receipt sign-off (B-08); pilot hardware validation (B-13).
- **Dependencies:** a dev-only `cross-spawn` advisory keeps CI's full audit failing until about 2026-12-12. The
  `engine.io` release-age exception can be removed on or after 2026-12-03.

## 13. Recommended next phase

1. **Staging environment** (infrastructure track, Q9) with the admin host, load-balancer routing and secrets.
   Then a **pilot dry run**: bootstrap → console onboarding → owner activation, on staging.
2. **Wire the E2E suite into CI** using the PostgreSQL/Redis services already in the workflow, plus
   `playwright install chromium`.
3. **Staff management for owners (B-05)**, reusing the invitation, reset and membership-status machinery built in
   Phases 2A and 2B.
4. **Restaurant settings (B-06) → daily close (B-07) → settled-bill void → receipt template** (after Q6).
5. **Once FORRES decides:** email delivery (Q8), scheduled suspension and grace periods (Q10), operator-management UI
   (Q11), and console branding.
