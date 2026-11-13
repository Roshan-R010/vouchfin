# Google Sign-In + Role/Permission System — Design Spec

Status: approved in principle by user 2026-11-13, refinements incorporated below.
Scope: replace username/password login with Google Sign-In, gated by an admin-managed
allowlist, with per-page and per-action permissions for Employee accounts. Preserve all
existing financial data, IDs, and functionality. No production DB changes and no deploy
as part of this work — local schema/migration files only, applied to local/dev DB during
implementation and verified there.

## 1. Data model

Extend `users` in place (do not create a parallel identity table) — it already carries FK
relations from `sessions`, `audit_events`, `installment_decisions`, `cheques.confirmed_by`,
and `loan_documents.uploaded_by`. Rewiring those would be pure churn for no benefit.

```prisma
model users {
  id            String   @id @db.Uuid
  username      String                 // display name only, no longer used for login
  email         String   @unique
  google_sub    String?  @unique        // set on first successful Google sign-in; permanent binding
  role          String                  // 'ADMIN' | 'EMPLOYEE'
  allowed_pages String[] @default([])   // page keys, see §3; ignored for ADMIN
  allowed_actions String[] @default([]) // action keys, see §3; ignored for ADMIN
  revoked_at    String?                 // ISO timestamp; non-null = access denied everywhere
  created_at    String
  // password_hash REMOVED in a follow-up migration after Google login is confirmed working (§5)
  sessions sessions[]
  audit_events audit_events[]
  installment_decisions installment_decisions[]
  confirmed_cheques cheques[]
  uploaded_documents loan_documents[]
}
```

`parties` gets one new column to make "whose money is this" unambiguous (§4):

```prisma
model parties {
  // ...existing fields...
  is_owner Boolean @default(false)
}
```
Enforced via a partial unique index so at most one party can ever be flagged owner:
`CREATE UNIQUE INDEX parties_single_owner ON parties ((true)) WHERE is_owner = true;`

No new tables. The allowlist *is* the `users` table: an invited-but-not-yet-signed-in
employee is a row with `email`/`role`/`allowed_pages`/`allowed_actions` set and
`google_sub` still null. There is no separate "pending invite" table — one row, one
lifecycle, fewer moving parts.

## 2. Login flow

1. Frontend renders Google's own Sign-In button (Google Identity Services `gsi/client`).
2. On success, Google hands the frontend a signed ID token (JWT) via a JS callback.
3. Frontend calls `POST /api/auth/google { idToken }`.
4. Server verifies the token using `google-auth-library`'s `OAuth2Client.verifyIdToken`,
   which checks signature (against Google's rotating public keys), **audience** (must
   equal our `GOOGLE_CLIENT_ID`), **issuer** (`accounts.google.com` or
   `https://accounts.google.com`), and **expiry** — all rejected by the library itself,
   not reimplemented by us. After that, explicitly check the payload's **`email_verified`
   claim is `true`** (the library does not reject on this by itself) and extract
   `email` + `sub`.
5. Look up `users WHERE email = <verified email>`. Three outcomes:
   - **No row**, or row has `revoked_at IS NOT NULL` → reject with a generic "not
     approved" error. No row is ever created here — this is what makes self-registration
     structurally impossible, not just policy.
   - **Row exists, `google_sub IS NULL`** → first login for this invite. Atomically claim
     it: `UPDATE users SET google_sub=? WHERE email=? AND google_sub IS NULL` inside the
     existing `transaction()` helper (Serializable, matching every other write in this
     codebase), then re-select the row. If the conditional update affects 0 rows (lost a
     race to a concurrent claim, or got revoked in between), treat as not-approved — do
     not fall through to "success" on a 0-row update.
   - **Row exists, `google_sub` already set** → must equal the token's `sub`. (In
     practice Google emails are unique per account, so this only guards a pathological
     edge case; it's a cheap equality check, not new complexity.)
6. On success, create a session exactly as today: random token, `sessions` row, `Secure`
   (proxy-aware)/`HttpOnly`/`SameSite=Strict` cookie, CSRF token returned via `/api/me`.
   Nothing downstream of "session created" changes.

`GOOGLE_CLIENT_ID` is the only new config value and is not secret (it's the audience
value, safe to ship to the frontend — this flow needs no client secret at all, since
nothing is exchanged server-to-Google). Works unchanged on `localhost` and the future
Hostinger domain, since ID-token verification isn't tied to a redirect URI — only Google
Cloud Console's "Authorized JavaScript origins" list needs both origins registered.

## 3. Authorization: page + action levels, default-deny

Two independent dimensions, both server-enforced on every request (the frontend also
hides disallowed UI, but that's convenience, never the actual gate):

- **Page keys** — one per logical section: `business_dashboard`, `personal_dashboard`,
  `loans`, `receipts`, `cheques`, `distributions`, `parties`, `documents`, `cash`,
  `notifications`, `audit`, `admin` (the employee-management page itself, ADMIN-only,
  never grantable via `allowed_pages`).
- **Action keys** — a short, deliberately small list of sensitive write actions that need
  *explicit* extra grant even when the employee has page access, since "can view this
  page" and "can delete/reverse/approve something on it" are different risk levels:
  `delete_account`, `delete_party`, `reverse_receipt`, `confirm_cheque_result`,
  `record_distribution`, `delete_document`. Plain create/edit (e.g. "add a new loan",
  "record a receipt", "upload a document") only needs page access — only the
  irreversible-or-financially-consequential actions get their own gate. This keeps the
  common case simple while satisfying "distinguishable where appropriate" without
  building a full view/create/edit/delete matrix for every single route.

Implementation: a single lookup table mapping every protected route (method + path
pattern) to `{page, action?}`, checked **once, at a single choke point** right after
`auth()` resolves the session and before any route-specific branch executes — not
scattered per-route. A route matched by the handler's dispatch logic but missing from
this table fails closed (403), not open — so a future route added without being
registered here is denied by construction, not by developer discipline. `role==='ADMIN'`
short-circuits to "everything allowed" (and is the only role that can ever reach
`admin`); `EMPLOYEE` must have the page in `allowed_pages`, and additionally the action
in `allowed_actions` when the route carries an action key.

**Freshness, not caching, for security-sensitive fields.** The existing `sessionCache`
(2-minute TTL) continues to cache only session *validity* (token → user_id/expiry) as a
performance optimization — that's unrelated to authorization and fine to leave as-is.
`role`, `allowed_pages`, `allowed_actions`, and `revoked_at` are **never cached** — every
authorized request does one small indexed lookup (`SELECT role, allowed_pages,
allowed_actions, revoked_at FROM users WHERE id=?`) and decides fresh. This is the whole
mechanism for "revoked users immediately lose access, including through already-existing
sessions" and "permission changes take effect on subsequent requests": there is no stale
copy of either to invalidate, because neither is ever cached. For 5 users this is a
trivial amount of extra query volume. The Admin's revoke action additionally deletes that
user's `sessions` rows outright (defense in depth / hygiene), but correctness doesn't
depend on that — the fresh `revoked_at` check alone is sufficient even if a session
row or the session cache briefly outlives revocation.

## 4. Resolving "whose money this is" — decoupled from "who's acting"

`is_owner` on `parties` (§1) replaces the current implicit assumption (`users.id ==
parties.id` for the one existing user) as the single, unambiguous source of truth for
"the business owner's party record" — enforced unambiguous by the partial unique index,
not by string-matching `roles ILIKE '%OWNER%'` (that convention stays for display/business
logic elsewhere, untouched; only this one decision point moves off it).

Grep across the codebase found **all** the places that currently conflate the acting
user's id with the owner's party id — this needs fixing at every one of them, not just
`personalDashboard`:

| File | What changes |
|---|---|
| `src/service.prisma.ts` (`personalDashboard`) | Filter `contributions` by resolved owner party id, not `actor` |
| `src/personal-analytics.ts` (3 functions) | Same swap in each |
| `src/cash.prisma.ts` (personal cash-delta queries, `ownerCashSource` check) | Same swap |
| `src/cash.prisma.ts:41` (`party.id===actor` self-partner check) | Compare against owner party id, not `actor`, so it stays correct when an Employee (not Ayyappan) performs the loan-funding action |

`actor` keeps meaning "the authenticated user performing this request" everywhere else
(audit log, idempotency keys, `confirmed_cheques`, `uploaded_documents`, cash-cutover
`actor_id`) — that attribution is correct as-is and must not change; only the
financial-position queries above were wrongly using it as a party id.

A small helper, resolved once per request where needed and not cached indefinitely
(the owner party essentially never changes, but correctness here matters more than
shaving one query): `getOwnerPartyId(): Promise<string>` — `SELECT id FROM parties WHERE
is_owner=true`. Fails loudly (500) if zero or more than one row match, rather than
silently picking one — this should be structurally impossible given the unique index, but
the check costs nothing and turns a schema-invariant violation into a loud failure instead
of wrong financial numbers.

## 5. Migrating the existing owner account safely

Staged, not a single risky cutover:

1. **Schema migration (additive only):** add `email`, `google_sub`, `role`,
   `allowed_pages`, `allowed_actions`, `revoked_at` to `users`; add `is_owner` to
   `parties` + the partial unique index. `password_hash` is untouched in this step.
   Existing row's `id` is never touched, so every FK relation (`sessions`,
   `audit_events`, `installment_decisions`, `cheques`, `loan_documents`) stays intact
   with zero data migration.
2. **Backfill (one-time, parameterized by env var, not hardcoded):** set the existing
   user's `email` (from an `OWNER_EMAIL` env var supplied at migration time — not needed
   until this step actually runs, which is outside this work's scope per "do not deploy
   yet"), `role='ADMIN'`, `revoked_at=NULL`. Set the matching `parties` row's `is_owner =
   true` (the row inserted at original `/api/setup` time, tagged `OWNER,INVESTOR` in
   `roles`).
3. **Dual-login window:** password login (`/api/login`) keeps working alongside Google
   login during this step — both paths lead to the same kind of session, so nothing else
   needs to branch on "how did you log in." This gives a safe rollback window: if Google
   sign-in has a problem post-deploy, the password path still works until it's confirmed
   good.
4. **Cutover:** once Google sign-in is confirmed working (locally now, then again after
   actual deployment later), remove the `/api/login` route and the `password_hash` column
   in a follow-up migration. This step is explicitly **not** part of this work — "fully
   replace" is the end state, reached in two commits, not one, so there's always a tested
   fallback during the transition.

## 6. Unchanged (explicitly verified, not assumed)

- CSRF: every non-GET request still requires `x-csrf-token` matching the session — no
  change to `checkOrigin`/CSRF-token comparison.
- Session cookie: `HttpOnly; SameSite=Strict`, `Secure` when `x-forwarded-proto: https`
  or the socket is encrypted (already fixed for proxy deployments in prior work) — no
  change.
- Idempotency keys, audit log, Serializable transactions — no change; `actor` continues
  to mean the real authenticated user id for all of these.

## 7. Testing

- **Unauthorized access:** no session → 401 on every protected route, including ones not
  yet imagined (table-driven test iterating the full route→page map).
- **Permission bypass attempts:** Employee without a page's key → 403 on that page's
  routes; Employee with page access but without the action key → 403 specifically on the
  gated action, 200 on the page's other routes; an unregistered/unknown path → 403, not a
  fallthrough.
- **Revoked sessions:** set `revoked_at`, confirm the *same, still-unexpired* session
  cookie is rejected on the very next request (not just after a fresh login) — this is
  the test that actually exercises the "no caching of security fields" design, not just
  the login path.
- **Permission changes take effect without re-login:** change `allowed_pages` mid-session,
  confirm the next request reflects it immediately.
- **Existing-user migration:** after backfill, the original user id is unchanged and
  every FK'd row (`sessions`, `audit_events`, `cheques.confirmed_by`,
  `loan_documents.uploaded_by`) still resolves correctly.
- **Financial calculations across multiple users:** Personal Dashboard, personal
  analytics, and personal cash-delta figures are identical regardless of whether the
  Admin (Ayyappan) or an Employee with `personal_dashboard` access is the one making the
  request — proves the owner-party-id resolution is correctly decoupled from `actor`.
- **Google ID-token verification:** inject a fake verifier in tests (don't hit real
  Google servers) covering: valid token → success; wrong audience → reject; expired →
  reject; `email_verified: false` → reject; email not on the allowlist → reject, no row
  created; concurrent first-login claim race → exactly one wins, the other gets a clean
  not-approved result, not a crash or duplicate binding.

## Open items deferred to actual deployment (not blocking this work)

- `OWNER_EMAIL` value and `GOOGLE_CLIENT_ID`/OAuth consent screen setup — needed when
  actually running the migration/deploying, not for writing or testing this code.
- Registering both the `localhost` and eventual Hostinger origins in Google Cloud
  Console.
