# Vouch home page and first-time business setup — plan

**Goal:** A public home page at `/`, the app at `/app`, and a one-step business setup (name + loan type switches) shown after sign-in until it is saved; editable later at `#/settings`.

**Architecture:** One-row `business_settings` table. Pure validation in `src/domain/business-settings.ts`; DB read/write in `src/business-settings.ts`; routes in `server.prisma.ts`; static `public/home.html` + `public/home.css`; setup/settings UI as a small new block in `public/app.js`.

**Spec:** `docs/superpowers/specs/2026-12-16-home-and-setup-design.md`

**Global constraints**
- CLAUDE.md Development Rules: idempotent, Serializable-transactional, audited writes; every route in `src/auth/permissions.ts`; vanilla JS.
- Edits to existing files stay small and local (another agent is changing cheque/bounce code in parallel).
- Login is not changed. Old loans of a switched-off type keep working everywhere; only Add Loan hides the type.
- Existing UI test fakes of `/api/me` have no `businessConfigured`: only an explicit `false` shows setup.
- Never run DB-writing commands against `DATABASE_URL`; the migration is not applied here.

**Review focus:** Owner/Admin-only PUT enforced on the server; `/api/me` stays public and cheap; `/app` asset paths and CSP; dev revision watcher covers the new files; Add Loan never leaves a hidden type selected.

---

## Task 1 — Validation and permissions (unit)

Files: `src/domain/business-settings.ts` (new), `src/auth/permissions.ts`, `tests/business-settings.test.ts` (new, added to `npm test`).

Interfaces:
- `parseBusinessSettings(data): {businessName:string; loanTypes:{solo:boolean;joint:boolean;through:boolean}}` — trims name, 1–80 chars, at least one type on; throws `Error` with `status=400`.
- `DEFAULT_LOAN_TYPES` (all true), `settingsView(row|undefined)` → `{configured, businessName, loanTypes}`.
- `Requirement` gains `{kind:'owner_admin'}`; `GET /api/settings` → `authenticated`; `PUT /api/settings` → `owner_admin`.

Tests: name trimmed; empty / 81 chars rejected; all types off rejected; missing loanTypes → all on; `settingsView(undefined).configured===false`; `requiredPermission('GET','/api/settings')` = authenticated, `PUT` = owner_admin.

## Task 2 — Migration, schema, service (DB)

Files: `prisma/migrations/20261216_business_settings/migration.sql`, `prisma/schema.prisma` (`business_settings` model), `src/business-settings.ts` (new), `tests/business-settings-db.test.ts` (new, added to `test:postgres:current`).

Interfaces: `getBusinessSettings()`; `saveBusinessSettings(data, actor)` — upsert row `id=1` inside `transaction`, audit `business_settings/1/updated`.

Test (rolled back): no row → `configured:false`; save → read back; save again updates (one row); invalid input rejected; audit row written. Runs only via `npm run test:postgres` when `TEST_DATABASE_URL` is set.

## Task 3 — Server routes, home page and `/app`

Files: `server.prisma.ts`, `public/home.html`, `public/home.css` (new), `tests/home-routes.test.ts` (new, added to `npm test`).

- `GET /` → `home.html` (dev script injected in dev); `GET /app` and `/app/` → `index.html` (Google client id substitution as before); `/home.css` static; dev revision list gains `home.html`, `home.css`.
- `GET /api/settings`, `PUT /api/settings` (idempotent; `owner_admin` check); `/api/me` adds `businessConfigured`, `businessName`, `loanTypes`.

Test (dummy unreachable `DATABASE_URL`, `NODE_ENV=test`, `startServer(0)`): `/` is home (contains `href="/app"`, not `/app.js`); `/app` contains `<div id="app">` and `/app.js`; `/home.css` is `text/css`; CSP header present.

## Task 4 — Front end

Files: `public/app.js`, `public/design.css` (few rules), `tests/business-setup-ui.test.ts` (new, added to `npm test`).

- `settingsFormHtml(settings)`, `wireSettingsForm(form, onSaved)`, `setupPage()` (Owner/Admin form; Employee message), `renderSettings()` at `#/settings` (Owner/Admin, else landing page).
- `init()`: `me.businessConfigured===false` → `setupPage()`; Next → `PUT /settings`, refresh `/me`, go to `#/business`.
- `shell()`: brand shows `businessName`; Management nav gets "Business settings" for Owner/Admin.
- `applyLoanTypeSettings(form, onChange)` in `renderNew`: hides switched-off type labels, moves selection to the first enabled type.

Tests: setup screen when not configured (Owner) with all three ticked; Employee sees "not set up yet"; unticking the last type is blocked (error, no PUT); saving PUTs `{businessName, loanTypes}`; brand shows business name; nav link only for Owner/Admin; `applyLoanTypeSettings` hides Joint when off and reselects Solo when Solo was the selected-but-off type.

## Task 5 — Docs

`CLAUDE.md`: routes table, Important Files, short "Home page and business setup" section.

Commands each task: `npm test`, `npm run typecheck`.
