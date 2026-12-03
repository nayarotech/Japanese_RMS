# Phase 2C — Restaurant Staff Management

**Date:** 2026-12-02 · **Builds on:** [Phase 1](phase-1-foundation.md), [Phase 2A](phase-2a-platform-foundation.md),
[Phase 2B](phase-2b-admin-ui.md) (committed as `f64e72f` and `ccf743f`) and the
[audit](../production-readiness/README.md). Those documents are unchanged.
**State:** implemented and verified locally. **Not committed, not deployed.**

## 1. Executive summary

Restaurant owners can now run their own staff, with no terminal, SQL or FORRES help. In the restaurant app
(`apps/web`) a new **スタッフ管理 (Staff Management)** screen lets the owner:

- invite a manager, cashier, waiter or kitchen employee to a branch, with a one-time activation link;
- see staff and invitations, with server-side search, filters and pagination;
- change a role, give someone a second branch, and disable or re-enable access per branch;
- revoke or reissue invitations, and issue password-reset links.

Employees activate through the **same** secure link flow FORRES uses for owners (Phase 2A), then sign in on the
existing login.

**One identity, many memberships.** A person is one global account. Their access is a separate membership per branch,
each with its own role and status. A person can be a cashier at branch A and a waiter at branch B, or work at two
restaurants. Disabling them at one place leaves every other place untouched.

**Branch choice at sign-in.** Before this phase the login silently picked one of a multi-branch person's branches.
Now it lists the person's own branches (only after the password is correct) and they choose. The current branch is
shown in the app.

**Policy.** Two rules are deliberately conservative until FORRES decides otherwise ([§16](#16-forres-decisions-required)):

- **Owner-only.** Managers did not have staff rights before, so they still don't.
- **Owners are FORRES's.** Staff management never creates, changes, disables or resets an owner. So the last owner
  of a restaurant can never be removed this way.

| Metric                           | Phase 2B | Phase 2C                                 |
| -------------------------------- | -------- | ---------------------------------------- |
| API tests                        | 628      | **657** (all passing)                    |
| Browser E2E tests                | 29       | **37** (all passing, 3 consecutive runs) |
| Migrations                       | 11       | 11 (no new migration needed)             |
| Production dependency advisories | 0        | 0                                        |
| New dependencies                 | —        | none                                     |

**All 20 acceptance criteria are met and verified** ([§14](#14-full-quality-gate-results), acceptance table below).

## 2. Features implemented

| Area             | What exists now                                                                                                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Staff list       | Name, email, every branch with its role and status, "(you)" marker. Search (name/email), role, status and branch filters; pagination. Empty, loading and error states                             |
| Invite staff     | Guided form: email, optional name, role, branch → review (with a warning when inviting a manager) → one-time link with copy, expiry and delivery note                                             |
| Staff details    | Per branch: change role (confirmation), disable / re-enable (confirmation + reason). Add another branch. Password-reset link. Invitation history                                                  |
| Invitations      | Waiting / expired / accepted / revoked filter; revoke (confirmation); reissue (new link, old one stops working). FORRES-issued owner invitations are shown as "Managed by FORRES" without actions |
| Activation       | Existing `/invite` page, now used for every role. New email: choose a password. Existing account: confirm with the current password                                                               |
| Branch selection | Login lists the person's branches and restaurants with their role at each; the chosen branch is shown under the brand mark in the navigation                                                      |
| Navigation       | "スタッフ" entry, visible only with `staff.manage`                                                                                                                                                |

## 3. Database migrations and schema changes

**No migration was needed.** Everything required already existed:

- `location_memberships.status`, `disabled_at` and `disabled_reason` (Phase 2B).
- `user_invitations` and `password_reset_tokens` (Phase 2A). Both already accept `issued_by_kind = 'staff'`.
- The runtime role already has the privileges needed (verified with `information_schema.role_table_grants`):
  - SELECT, INSERT and UPDATE on memberships, invitations and reset tokens
  - UPDATE on staff sessions
  - INSERT on the audit trail

Nothing was dropped or rewritten, and no earlier migration was modified. Existing owners keep working unchanged.

## 4. Backend APIs

All are under `/api/v1`, behind the existing staff session, CSRF + Origin checks and the per-session mutation rate limit.

| Method & path                                               | Purpose                                                                                               |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `GET /staff/branches`                                       | Branches the caller manages                                                                           |
| `GET /staff/members?q&role&status&locationId&page&pageSize` | Staff list (grouped per person), server-side filters, `total`                                         |
| `GET /staff/members/:userId`                                | One person: memberships at the caller's branches, reset eligibility, invitation history               |
| `POST /staff/invitations`                                   | Invite `{email, displayName?, role, locationId}` → link returned **once** (`Cache-Control: no-store`) |
| `GET /staff/invitations?status&q&page&pageSize`             | Invitations of the caller's branches. Never tokens or hashes                                          |
| `POST /staff/invitations/:id/reissue`                       | New link, same person/branch/role; supersedes the open one                                            |
| `DELETE /staff/invitations/:id`                             | Revoke an open invitation                                                                             |
| `PATCH /staff/members/:userId/memberships/:locationId`      | Change role `{role, currentRole}`; a stale `currentRole` gives 409 `membership_changed`               |
| `POST /staff/members/:userId/memberships`                   | Give another branch `{locationId, role}`                                                              |
| `POST …/memberships/:locationId/disable` · `/enable`        | `{reason}` (3–500 characters). Idempotent (`changed: false`)                                          |
| `POST /staff/members/:userId/password-reset`                | Reset link returned once                                                                              |

**Changed:** `POST /auth/login`. A person with more than one active membership who sends no `locationId` now gets
`409 location_selection_required`, with `details.locations = [{locationId, locationName, restaurantName, role}]`.
The list is sent only after the password was verified, contains only their own active memberships, and no session
is created.

**Shared code instead of duplicates.** The link mechanics moved from `platform-admin` into
[`identity/application/links.ts`](../../apps/api/src/modules/identity/application/links.ts), and FORRES and owners now
use the same code:

- `createInvitation`
- `createPasswordResetLink`
- the link URL helpers

`platform-admin` re-exports them, so its behaviour and tests are unchanged. Redemption (`onboarding.ts`) was already
shared.

New code: [`modules/staff/application/staff.ts`](../../apps/api/src/modules/staff/application/staff.ts) and
[`modules/staff/http/routes.ts`](../../apps/api/src/modules/staff/http/routes.ts).

## 5. Staff role and permission rules

The existing role model is kept (`owner`, `manager`, `cashier`, `waiter`, `kitchen`); code checks permissions, never
role names. One permission was added, `staff.manage`:

| Role                     | Before           | Phase 2C                                                                              |
| ------------------------ | ---------------- | ------------------------------------------------------------------------------------- |
| owner                    | every permission | every permission, including `staff.manage`                                            |
| manager                  | every permission | unchanged; **not** `staff.manage` (default owner-only until FORRES approves a policy) |
| cashier, waiter, kitchen | unchanged        | unchanged                                                                             |

Enforced on the server for every request (the UI only mirrors it):

1. **Permission.** The caller needs `staff.manage`.
2. **Branch scope.** The caller manages only branches where they hold an **active** membership that grants
   `staff.manage`. Owning branch A gives nothing at branch B. Anything outside that scope is reported as 404, so other
   restaurants' or branches' staff cannot be discovered.
3. **No privilege escalation.**
   - A role can be assigned only if the caller holds **every** permission of that role (`coversRole`).
   - `owner` is not an assignable value at all (rejected with 400 by validation).
4. **Owners are protected.** An owner membership is never changed, disabled, reset or given another branch through
   staff management (`staff_owner_protected`). With (3), this means **the last active owner can never be removed**.
5. **No self-service changes.** Nobody changes their own role, disables themselves or resets their own password here
   (`staff_self_change`).
6. **Concurrency.** A role change carries the role the owner was looking at; a concurrent change returns 409.

Refused attempts are written to the restaurant audit trail (`staff.access_denied`), with the code, method and route.
This covers a missing `staff.manage`, self-change, owner protection, escalation and refused resets.

## 6. Invitation and activation security

Staff invitations use the Phase 2A mechanism unchanged; there is no weaker staff variant.

- **Token:** 256-bit random, only its SHA-256 hash stored. It is in the URL **fragment** (`/invite#…`), so it is never
  sent to a server or written to access logs, and it is removed from the address bar on load.
- **The link is returned once.** It is never stored, logged, listed or audited. The UI holds it in component state
  only (E2E checks Web Storage).
- **Binding:** the invitation fixes tenant, branch, email and role. The accept request is a strict schema, so extra
  `role`, `locationId` or `email` fields are rejected (tested).
- **Lifetime:** expires after 72 h by default (`INVITATION_TTL_HOURS`). Issuing again or reissuing supersedes the open
  invitation. Revocation is supported.
- **Single use under concurrency:** a row lock plus a conditional update. Two simultaneous redemptions produce exactly
  one account and one membership (tested).
- **Rate limits:** lookup and accept are limited per IP. Unknown, expired, used and revoked links all return the same
  neutral `link_invalid`.
- **Existing accounts:**
  - The person proves ownership with their **current password**.
  - Only the new membership is added; the password is never overwritten (tested by comparing the hash).
  - The activation page names only the inviting restaurant, never the person's other workplaces (tested).

## 7. Membership lifecycle

| Action            | Effect                                                                                                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Invite → accept   | Creates the account (new email) or reuses it (existing), plus one membership with the invited role                                                                                                                 |
| Change role       | Applies on the **next request** of every existing session at that branch (the role is re-read per request). That branch's sockets are dropped and reconnect into the new role's rooms (tested with real Socket.IO) |
| Add branch        | Only for someone who already works at one of the caller's branches; anyone else is invited. Duplicate → 409 `already_member`                                                                                       |
| Disable           | Membership `disabled` with time and reason. That branch's sessions are revoked and sockets dropped immediately. Login to that branch is refused. Other branches and restaurants are untouched (tested)             |
| Re-enable         | Membership active again; the person signs in normally                                                                                                                                                              |
| Removing a branch | Done by disabling that branch's membership: history stays auditable, nothing is deleted                                                                                                                            |

Orders, dining sessions, payments, receipts and audit rows keep their actor ids; nothing is deleted (tested: a dining
session opened by an employee is intact after they are disabled).

## 8. Multi-branch login behavior

1. One active membership: sign-in proceeds as before.
2. Several: the server answers 409 with the person's own branches. The login page shows them (branch, restaurant and
   role). The password stays in component memory while the person chooses.
3. The chosen `locationId` is validated against the person's **active** memberships. The session (cookie, CSRF token,
   sockets, every query) is bound to that branch.
4. The branch name is shown under the brand mark in the navigation.
5. Switching branch means signing in again and choosing the other branch, which creates a new session.

A wrong password never reveals the branch list. Branch-isolation tests from Phase 1 still pass. One of them pinned the
old "the server picks a branch" behaviour; it now asserts the new "must choose" behaviour.

## 9. Password recovery restrictions

The existing Argon2id reset service is reused unchanged:

- single use, 30 minutes, hash-only storage, rate-limited
- every session revoked after a reset
- no password disclosure; nobody sets another person's password

**The multi-restaurant rule.** A password belongs to the global account, so a reset affects every restaurant where
that person works. An owner may therefore issue a reset link **only** when all of these hold:

- the person is not an owner, and not the caller;
- every membership the person has at this restaurant is at a branch the caller manages;
- the person has **no membership at any other restaurant**.

The last check reads the person's own rows in a narrowly scoped database context, for a yes/no answer only.

Otherwise the API refuses with `staff_reset_not_allowed` and the UI says the employee should contact FORRES support.
The refusal never says where else the person works (tested).

**Limitation.** Such a person currently has **no reset path** apart from remembering their password. FORRES's console
resets owners only (Phase 2A), and there is no self-service reset yet. See §15 and §16.

## 10. Restaurant UI screens

- **`/admin/staff` — スタッフ管理.** Tabs: スタッフ / 招待.
  - Staff list with search, role, status and branch filters (branch only when there are several), pagination and
    "詳細".
  - Header button "+ スタッフを招待".
- **Invite dialog:** form → 招待内容の確認 → one-time link (コピー → "コピーしました" for this link only), expiry and
  delivery note.
- **Staff details dialog:** per-branch role selector + 役割を変更 (confirmation dialog), 無効化 / 再有効化
  (confirmation + reason), 別の店舗を追加, パスワード再設定リンクを作成, 招待履歴. Owners and oneself are shown read-only,
  with an explanation.
- **Login:** 店舗を選択 step for multi-branch accounts.
- **Navigation:** "スタッフ" item (only with `staff.manage`); the current branch name under the brand mark; the
  sidebar now scrolls on short screens.

Japanese is the default and English is complete: the i18n check passes with **886 keys** in both catalogues. New
Japanese strings are marked `draft` in `translation-status.json` for partner review. Selects have explicit accessible
names, dialogs are labelled, and everything is reachable by keyboard. The 390 px phone layout is tested.

## 11. Audit events

Written to the existing restaurant audit trail (`audit_events`, append-only), in the same transaction as the change.

| Action                                     | Metadata (never a token, password or cookie)                                     |
| ------------------------------------------ | -------------------------------------------------------------------------------- |
| `staff.invitation.issued`                  | target branch, email, role, expiry, superseded ids, `reissuedFrom` when reissued |
| `staff.invitation.revoked`                 | target branch, email, role                                                       |
| `invitation.accepted` (existing)           | role, whether the account was created                                            |
| `staff.role.changed`                       | target branch, before/after role                                                 |
| `staff.membership.added`                   | target branch, role                                                              |
| `staff.membership.disabled` / `.enabled`   | target branch, role, reason, before/after status, sessions revoked               |
| `staff.password_reset.issued`              | reset-link id, expiry                                                            |
| `auth.password_reset_completed` (existing) | sessions revoked                                                                 |
| `staff.access_denied`                      | refusal code, method, route                                                      |

Each row records the acting user, tenant, the actor's session branch (`location_id`), target (`target_type` /
`target_id`), request id, IP and time. A test asserts that no audit row contains a link, token or password hash.

## 12. Security test results

New file [`apps/api/test/security/staff-management.test.ts`](../../apps/api/test/security/staff-management.test.ts):
**29 tests, all passing**, against real PostgreSQL (runtime role, RLS on), real Redis and real Socket.IO.

| Spec area         | Covered                                                                                                                                                                                                                                                                                                                                                              |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Permissions       | Owner manages; manager, cashier, waiter, kitchen get 403 (each, and audited); no self change/disable/reset; owners protected (last owner stays active); `owner` never assignable (invite, change, add branch)                                                                                                                                                        |
| Isolation         | Restaurant 2 cannot list, view, invite into, disable, revoke, reissue or reset restaurant 1's staff (404); an owner of branch A2 has no control over branch A                                                                                                                                                                                                        |
| Invitations       | New staff activation with exact role; existing account with current password (hash unchanged, other restaurant not revealed); wrong password keeps the link usable; supersession, reissue, revocation and expiry fail neutrally; concurrent acceptance → one account; role/branch/email tampering rejected; duplicate member 409; FORRES owner invitations protected |
| Sessions          | Role downgrade applies on the next request and drops sockets; stale role → 409; disable revokes the session, drops the socket and blocks login; re-enable restores; per-branch roles; disabling one branch leaves the other; disabling at restaurant 1 leaves restaurant 2                                                                                           |
| Password recovery | Valid reset ends sessions and is single use; expired link neutral; refused for someone who works at another restaurant or at a branch the owner does not manage                                                                                                                                                                                                      |
| Data integrity    | An employee's dining session survives their deactivation; memberships and invitations stay listable with status                                                                                                                                                                                                                                                      |
| Audit / search    | Every action present with before/after; no tokens in the audit trail; pagination, role filter, LIKE wildcards escaped                                                                                                                                                                                                                                                |
| Branch login      | Wrong password reveals nothing; multi-branch owner chooses; the chosen-branch session cannot read the other branch's data                                                                                                                                                                                                                                            |

## 13. Browser E2E results

**Setup.** The Phase 2B stack is unchanged except for one detail. The isolated admin console now runs on **:3300**,
built into `.next-e2e`, so a developer's own `next dev` servers keep running:

- RMS web on :3000
- admin on :3100
- API on :4000

The stack uses database `restaurant_platform_e2e` (recreated each run) and Redis DB 13. It never touches development
data.

**Real paths.** The new spec [`06-staff-management.spec.ts`](../../apps/admin/e2e/06-staff-management.spec.ts) drives
everything through the browser UI:

- FORRES's console: create the restaurant, add the second branch
- the RMS activation page and login
- スタッフ管理
- direct `fetch` calls from a signed-in page, with its CSRF token, to prove the API refuses what the UI hides

**Results: 37 / 37 passed on three consecutive full runs (34.9 s, 34.5 s, 34.6 s).** That is the 29 Phase 2B
scenarios plus 8 new ones:

| Test                         | Covers (spec steps)                                                                                                                                                                                                                                                                                            |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner opens Staff Management | 1–4: FORRES creates the restaurant, the owner activates, signs in, sees themselves ("（あなた）", オーナー); current branch shown                                                                                                                                                                              |
| Invite a cashier             | 5–7, 12: guided form → review → link; copy puts exactly that link on the clipboard and nothing in Web Storage. The cashier activates, lands on テーブルマップ, has no スタッフ link, the page says 権限がありません, the API answers 403                                                                       |
| Waiter and kitchen           | 8–11: waiter lands on フロア, kitchen on キッチン; both listed as 承諾待ち until accepted                                                                                                                                                                                                                      |
| Role change                  | 13–14: cashier → kitchen with confirmation; the cashier's already-open browser loses テーブル, gains キッチン, and `/floor/tables` → 403                                                                                                                                                                       |
| Disable / re-enable          | 15–18: reason required. The waiter's open screen goes to login and sign-in is refused (アクセス権がありません). Re-enable → the status filter shows 有効 → sign-in works again                                                                                                                                 |
| Password reset               | Owner issues a link → the employee sets a new password → their open session ends → the link cannot be reused → the new password works                                                                                                                                                                          |
| Multi-branch                 | 19–20: FORRES adds 二号店 for the same owner, who joins with their current password. The owner chooses 本店 at sign-in and gives the kitchen employee 二号店 as ホール担当. That employee chooses 二号店 → lands on Floor. Kitchen and staff APIs → 403 there. Signing in again at 本店 → Kitchen, tickets 200 |
| Phone (390×844)              | Header and content have no horizontal overflow; the invite button and the form's next button are in view                                                                                                                                                                                                       |

**Real bugs and test issues the first runs found:**

- _Real (accessibility):_ each select's accessible name included all of its option texts. The selects now carry
  explicit names ("役割", "店舗").
- _Real (test infrastructure):_ the E2E admin used port 3100 and the default `.next` folder, so it could not run
  while a developer's admin dev server was up. It now uses its own port and build folder.
- _Test-only:_ the production web build reads `packages/contracts/dist`, which has to be rebuilt after a contracts
  change. There was also one locator ambiguity and one navigation race in the new spec.

## 14. Full quality-gate results

All run locally against PostgreSQL 18 and Redis 8.

| Check                             | Result                                                                                                                                                                                                                                                   |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Baseline before changes           | API 628 / 628 (matches the Phase 2B report)                                                                                                                                                                                                              |
| `pnpm test`                       | **API 657 / 657 (38 files)**, marketing 13 / 13                                                                                                                                                                                                          |
| New API tests                     | 29 in `staff-management.test.ts`; 1 branch-isolation test updated to the new must-choose login                                                                                                                                                           |
| Regression suites                 | Tenant and branch isolation, POS/dine-in, QR, kitchen, Floor, checkout, receipts, entitlements, menu scheduling, online ordering, WebSocket, Redis outage, all Phase 2A/2B platform suites: all pass                                                     |
| Browser E2E (`test:e2e`)          | **37 / 37**, three consecutive runs                                                                                                                                                                                                                      |
| `pnpm typecheck`                  | Pass (7 packages)                                                                                                                                                                                                                                        |
| `pnpm lint` / `pnpm format:check` | Pass                                                                                                                                                                                                                                                     |
| i18n parity                       | web **886 keys** (ja = en; 782 at Phase 2B), admin 415 keys                                                                                                                                                                                              |
| `pnpm build`                      | Pass: contracts, config, admin, marketing, api, web, worker. Web and admin were built with `NEXT_DIST_DIR=.next-e2e` so the developer's running `next dev` servers were not disturbed. That mode skips Next's own type check; `pnpm typecheck` covers it |
| `pnpm audit --prod`               | **No known vulnerabilities**                                                                                                                                                                                                                             |
| `pnpm audit` (incl. dev)          | 1 critical + 2 moderate, **dev-only** (eslint → `cross-spawn`, `minimatch`), unchanged. The 14-day release-age policy was **not** changed                                                                                                                |

No dependencies were added or changed (`package.json` and `pnpm-lock.yaml` are untouched).

### Acceptance criteria

| #   | Criterion                                    | Status | Evidence                                                                     |
| --- | -------------------------------------------- | ------ | ---------------------------------------------------------------------------- |
| 1   | Owners can view their authorized employees   | ✓      | API list/detail tests; E2E staff list                                        |
| 2   | Owners can invite staff without FORRES       | ✓      | E2E invites cashier, waiter, kitchen                                         |
| 3   | Activation through secure one-time links     | ✓      | API invitation tests; E2E activation, token removed from URL, not in storage |
| 4   | Existing accounts can safely accept          | ✓      | API test (current password, hash unchanged); E2E owner joins a second branch |
| 5   | Roles and permissions enforced server-side   | ✓      | 403 for every non-owner role; E2E direct API calls with CSRF refused         |
| 6   | Role changes cannot escalate privileges      | ✓      | `coversRole`, `owner` unassignable, self-change refused (tests)              |
| 7   | Owners can disable and re-enable memberships | ✓      | API + E2E                                                                    |
| 8   | Disabled staff lose protected access         | ✓      | Next request 401, socket dropped, login refused (API + E2E)                  |
| 9   | Multi-restaurant identities remain isolated  | ✓      | Restaurant-2 owner joins restaurant 1; disable/reset/listing tests           |
| 10  | Multi-branch assignments work                | ✓      | Per-branch roles (API + E2E branch selection)                                |
| 11  | Last active owner cannot be removed          | ✓      | Owner protection + self-protection tests                                     |
| 12  | Sensitive staff actions audited              | ✓      | Audit test (all actions, no tokens)                                          |
| 13  | Usable in Japanese                           | ✓      | Whole E2E flow runs on Japanese labels                                       |
| 14  | English translations complete                | ✓      | i18n parity 886 = 886                                                        |
| 15  | Existing RMS functionality unaffected        | ✓      | All earlier API suites and all 29 Phase 2B E2E scenarios pass                |
| 16  | Real browser tests pass                      | ✓      | §13                                                                          |
| 17  | API, security and integration tests pass     | ✓      | §12, §14                                                                     |
| 18  | Production builds succeed                    | ✓      | §14                                                                          |
| 19  | No new production vulnerabilities            | ✓      | §14 (`pnpm audit --prod`)                                                    |
| 20  | Unfinished / policy items documented         | ✓      | §15–§17                                                                      |

## 15. Known limitations

- **No reset path for people who work at several restaurants.**
  - Restaurants are refused by design (§9). FORRES's console resets owners only, and there is no self-service
    "forgot password".
  - The fix is either extending the FORRES reset to staff or adding email self-service (needs Q8).
- **Copy-link delivery.** Whoever holds an invitation link can redeem it, so the owner must send it only to that
  person. Email delivery (Q8) removes this.
- **Account-existence hint.** The activation page tells the link holder whether the email already has an account
  (it must, to ask for the current password). The issuer holds the link, so an owner can learn whether an email is
  registered on the platform, though never where. Email delivery would remove this too.
- **Reason length.** Disable/enable reasons need at least 3 characters (the Phase 2B database constraint), so "退職"
  alone is too short. The form says so.
- **Branch switching** is sign-in again; there is no in-app switcher.
- **Profiles.** Names are the person's global display name; owners cannot edit employees' names or emails.
  - There are no employee codes or POS PINs (the README's later items).
- **Plan limits.** Staff numbers are not limited; no plan defines a limit yet.
- **Restaurant audit viewer.** Staff actions are recorded but there is no restaurant-side audit screen; FORRES sees
  platform events only.
- **E2E port change.** The isolated E2E admin now runs on **:3300** with its own `.next-e2e` build directory, so it no
  longer collides with a developer's `next dev` on :3100 (the RMS E2E build already worked this way). Nothing else
  changed.

## 16. FORRES decisions required

| Decision                                                                                                        | Current behaviour                                   |
| --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| May managers manage staff? If yes: which roles may they assign, and at which branches?                          | Owner-only (`staff.manage` not granted to managers) |
| Should owners be able to add co-owners or manage other owners?                                                  | No: owners are FORRES-managed                       |
| Recovery for people who work at several restaurants: FORRES-issued staff resets, or self-service by email (Q8)? | Restaurants cannot reset them                       |
| Invitation delivery: copy-link (pilot) or system email (Q8)                                                     | Copy-link                                           |
| Staff limits per plan (Q12)                                                                                     | None                                                |
| Japanese copy review of the new strings                                                                         | Marked `draft`                                      |
| Pilot: will any staff work at several branches (Q2)?                                                            | Supported (branch selection)                        |

## 17. Remaining production blockers

These are carried from the audit and earlier phases, and are not addressed here:

- **Infrastructure:** hosting, TLS, DNS, managed PostgreSQL/Redis, secret manager, backups and restore drill,
  monitoring (B-09, Q9).
- **Restaurant-side features:**
  - restaurant settings (B-06)
  - daily close and settled-bill void (B-07)
- **Compliance:** tax and receipt sign-off (B-08); pilot hardware validation (B-13).
- **Process:** email delivery (Q8); the E2E suite is still not wired into CI.
- **Dependencies:** the dev-only `cross-spawn` / `minimatch` advisories remain visible (not production; release-age
  policy unchanged).

B-05 (staff management) is resolved by this phase, subject to the policy decisions in §16.

## 18. Recommended next phase

1. **Restaurant settings (B-06)**, then **daily close and settled-bill void (B-07)**, then the receipt template
   (after Q6).
2. **Staging + pilot dry run** (Q9). Use pilot checklist S-1..S-5, which this phase now supports end to end.
3. **Wire the E2E suite into CI.**
4. **Once FORRES decides:**
   - manager staff rights
   - FORRES or email resets for multi-restaurant staff
   - email delivery (Q8)
   - a restaurant-side audit view
