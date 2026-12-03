# staff

**Purpose:** People who work at a restaurant and what role they hold at which branch, managed by the restaurant's
owner without FORRES (Phase 2C, audit B-05).

**Owns**

- Staff management use cases ([application/staff.ts](application/staff.ts)): list and search staff, invite
  (one-time copy link), reissue/revoke invitations, change a role, give another branch, disable/re-enable a branch
  membership, issue a password-reset link.
- The HTTP API under `/api/v1/staff/*` ([http/routes.ts](http/routes.ts)).

**Does not own**

- Identities, credentials, sessions and link redemption (`identity`). The one-time link mechanics are shared with
  FORRES in `identity/application/links.ts`. Permission definitions (`authorization`: `staff.manage`).

**Rules** (enforced here, mirrored by the UI)

- `staff.manage` is owner-only until FORRES approves a manager policy.
- An owner manages only branches where they themselves hold an active owner membership.
- Owner memberships are FORRES's (never changed, disabled, reset or created here), so the last owner cannot be removed.
- Nobody changes, disables or resets themselves; nobody hands out a role more powerful than their own.
- Password resets change the global password: only for people who work at this restaurant only, at branches the
  caller manages.
- Disabling revokes that branch's sessions and sockets; a role change drops that branch's sockets (HTTP re-reads the
  role on every request). Nothing is deleted. Every action, including refused attempts, is in the restaurant audit
  trail.
