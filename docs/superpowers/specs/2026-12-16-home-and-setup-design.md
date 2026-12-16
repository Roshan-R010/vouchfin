# Vouch home page and first-time business setup — design

Date: 2026-12-16 · Status: awaiting approval · Vouch only (not for priyamfin.in)

## Why

A lender arriving at Vouch should first see what it is, then open their own space and set up their
business in one short step, without anyone editing config files for them.

## Goals

- A **home page** at `/`: what Vouch does, in plain words, and a **Start** / **Open my account**
  button.
- The app itself moves to `/app` (same single-page app, same hash routes: `/app#/business`, …).
- After sign-in, if the business is not set up yet, a **setup step** before anything else:
  - Business name (required).
  - Loan types: Solo, Joint, Through — all **ticked by default**, at least one must stay ticked.
  - **Next** saves and opens the Business dashboard.
- The business name shows in the app header. A loan type switched off is hidden from Add Loan only;
  existing loans of that type keep working and stay in every report.
- The settings can be changed later from a small **Business settings** screen (Owner/Admin only).

## Non-goals

- No payment, no plans, no pricing.
- Login is **not** changed or written: the existing sign-in (Google, password fallback, first-time
  `/api/setup`) stays exactly as it is. Start simply leads to it.
- No multi-lender separation yet (one business per database for now).
- No logo, no PDF branding yet.

## Approaches considered

1. **Separate static home page + `business_settings` table (chosen).** `public/home.html` +
   `home.css` served at `/`; the app at `/app`. A one-row table holds business name and loan type
   switches. Clean split between the public page and the private app.
2. Home page as another hash route inside the app. Simpler serving, but the public page would load
   the whole app script and its login checks. Rejected.
3. Keep settings in `.env`. Exactly what the lender should not have to touch. Rejected.

## The design

### Data

- Migration `20261216_business_settings`: table `business_settings` (`id INT PRIMARY KEY CHECK
  (id=1)`, `business_name TEXT NOT NULL`, `solo_enabled`, `joint_enabled`, `through_enabled`
  BOOLEAN NOT NULL DEFAULT TRUE, `created_at`, `updated_at`). No row = not set up.

### API

- `GET /api/settings` → `{configured, businessName, loanTypes:{solo,joint,through}}` (any signed-in
  user; page key reuse: allowed for everyone signed in).
- `PUT /api/settings` `{businessName, loanTypes}` (Owner/Admin only): validates name (1–80 chars
  after trim) and at least one type on; idempotent, transactional, audited
  (`business_settings.updated`).
- `/api/me` adds `businessConfigured` and `businessName` so the app can route without a second
  call.
- Both routes added to `src/auth/permissions.ts`.

### Front end

- `/` → `home.html`: header with Vouch name, a short hero line, three short sections (loans and
  partner shares to the paisa; post-dated cheques and installments; schedules, collections and
  PDFs), and the Start button → `/app`. Static, no API calls, same CSP.
- `/app` → existing `index.html`. Asset paths stay absolute so nothing else changes.
- In `init()` (`public/app.js`): after sign-in, if `!me.businessConfigured` and the user is
  Owner/Admin, show the setup screen instead of routing; an Employee sees "Your business is not set
  up yet. Ask the owner."
- Header shows `businessName`.
- Add Loan hides the type buttons switched off; Edit Loan of an existing loan always shows its own
  type.
- `#/settings` (Owner/Admin): same form as setup, to change it later; link in the nav.

## Testing

UI tests for the setup screen (shown when not configured, defaults ticked, cannot untick all),
Add Loan hiding a switched-off type, header name; server test that `/` serves home and `/app` the
app; DB test (isolated DB) for settings read/write and validation.

## Left to the builder

Home page copy and look (plain, matching the app's existing style), exact nav placement of
Business settings.
