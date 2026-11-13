# CLAUDE.md — Ayyappan Finance

Private family finance management app for Ayyappan's money-lending business in India.
Tracks loans, repayments, cheques, investor shares, and cash balances.

---

## Architecture

**Stack**: Node.js ≥24 (ESM), TypeScript, Prisma ORM, PostgreSQL (Supabase hosted).
No framework — vanilla HTTP server via `node:http`. No build step; TypeScript runs with `node --watch`.

**Active server**: `server.prisma.ts` — Prisma/PostgreSQL. Run with `npm run dev`.
**Legacy server**: `server.ts` — old SQLite version kept as historical reference. Do NOT use.

**Frontend**: Single-page app in `public/app.js`. Vanilla JS, hash-based routing (`#/page`), no framework.
CSS split: `styles.css` (global), `design.css` (cards/layout), `dashboard.css` (dashboard), `today.css`, `yesterday.css`, `new-loan.css`, `responsive.css`.

**Data layer**: `src/prisma-db.ts` wraps Prisma with raw SQL helpers (`one`, `all`, `run`, `transaction`).
All write transactions use `Serializable` isolation. `src/db.ts` is the old SQLite equivalent — legacy only.

**Domain logic** (pure, no I/O):
- `src/domain/money.ts` — `calculateLoan`, `allocate` (largest-remainder), `contributions`
- `src/domain/accounts.ts` — `classifyAccount` (validates type/arrangement combos)
- `src/domain/schedule.ts` — `scheduleByCount`, `scheduleByAmount`, `manualSchedule`, `scheduleDates`

**Service layer**:
- `src/service.prisma.ts` — CRUD for accounts, parties, receipts; dashboard data; cheque confirmation
- `src/cash.prisma.ts` — cash movement ledger (see Cash Tracking below)
- `src/business-analytics.ts` — reporting period, profit forecast, partner breakdown
- `src/external-managers.ts` — Ganesh and True Finance manager rules (ID-based, never name-based)

**Reports**: `src/pdf.ts` (plain-text PDF via text stream), `src/cheque-pdf.ts` (deposit worklist PDF).

---

## Database Schema

All amounts are **integer paise** (1 paise = ₹0.01). Dates are ISO strings (`YYYY-MM-DD`). Timestamps are ISO strings.

Key tables:

| Table | Purpose |
|---|---|
| `parties` | Borrowers, investors, managers, organisations. Roles are comma-separated strings. `kind`: PERSON or ORGANIZATION. |
| `accounts` | Loans. `type`: SOLO_SELF_MANAGED, JOINT_SELF_MANAGED, EXTERNAL. `arrangement`: NONE, OWN_STAKE_EXTERNALLY_MANAGED, MANAGED_POOL. |
| `contributions` | Per-investor share of a loan. `input_basis`: FACE_SHARE or NET_CASH. |
| `installments` | Repayment schedule rows. Each has `sequence_no`, `due_date`, `amount_paise`. |
| `receipts` | Confirmed payments. `reversal_of` links a reversal to the original. |
| `cheques` | One cheque per installment (self-managed loans only). `status`: PENDING → PASSED or BOUNCED. |
| `distributions` | Recorded payouts to external investors (External loans only). |
| `audit_events` | Immutable event log for every write. |
| `request_keys` | Idempotency cache (one row per write key per actor). |
| `sessions` | Active login sessions (7-day expiry). |
| `users` | Credentials. First user is always Ayyappan; their `parties` row has role OWNER. |
| `cash_cutover` | Singleton (id=1). Cash tracking start date and actor. |
| `cash_movements` | Each cash event (OPENING, ADD_FUND, LOAN_OUT, COLLECTION, etc.). |
| `cash_allocations` | Per-party ownership and custody delta for each movement. |

Prisma schema: `prisma/schema.prisma`. Migrations: `prisma/migrations/`.
Generated client: `src/generated/prisma/` (excluded from git; rebuilt by `npm install`).

---

## Loan Types

### 1. Ayyappan Solo (`SOLO_SELF_MANAGED`, arrangement `NONE`)
Ayyappan funds 100% and collects repayments. One contributor: Ayyappan.
Requires a borrower and a schedule. Cheques auto-created per installment.

### 2. Joint (`JOINT_SELF_MANAGED`, arrangement `NONE`)
Ayyappan and partners co-invest. Ayyappan manages collections.
Requires at least one additional investor and a schedule. Face-value installments show full loan amount.

### 3. External (`EXTERNAL`)
Ayyappan invests through an outside manager. Two sub-types determined by **Through**:

- **Through Ganesh** → arrangement `OWN_STAKE_EXTERNALLY_MANAGED`. Tracks Ayyappan's stake only. No borrower schedule, no cheques. Single contributor (Ayyappan).
- **Through True Finance** → arrangement `MANAGED_POOL`. Tracks the pool Ayyappan manages (can include Ganesh as investor). No borrower schedule, no cheques.

The arrangement is derived from the manager ID, never entered separately.
Manager IDs are configured in `src/external-managers.ts` (env overridable: `FINFAM_GANESH_MANAGER_ID`, `FINFAM_TRUE_FINANCE_MANAGER_ID`).

---

## Financial Calculations

### Upfront Interest Deduction
Interest is **deducted from the face value up front**, never added.

```
face_paise = net_paise + interest_paise
```

Example: ₹5L at 17% → interest = ₹85,000 → net cash disbursed = ₹4,15,000 → borrower owes ₹5,00,000.

Calculation: `calculateLoan(face, rateNumerator, rateDenominator, 'half-up')` in `src/domain/money.ts`.

### Contributor Allocations

`contributions(loan, basis, entries)` computes each investor's share:

- **`FACE_SHARE`**: Investors enter face-value shares. Profit allocated proportionally, net cash derived.
- **`NET_CASH`**: Investors enter actual cash amounts. Face and profit derived.

Profit split uses **largest-remainder allocation** (`allocate`) to ensure exact paise reconciliation.

### Account Reference Format
`LN{MON}{day}-{sequence}` e.g., `LNNOV9-1` for the first loan agreed 9 Nov. Sequence increments per calendar date.

---

## Dashboard Separation

### Business Dashboard (`/api/dashboard/business`, `#/business`)
Includes **only `SOLO_SELF_MANAGED` and `JOINT_SELF_MANAGED` loans**.
Shows: cheque operations (today/yesterday/bounced/upcoming), reporting-period analytics (loans, capital, profit), partner breakdown, profit forecast, available managed cash.

### Personal Finance Dashboard (`/api/dashboard/personal`, `#/personal`)
Shows **Ayyappan's own proportional share** across all three loan types.
Uses `contributions` table filtered to `party_id = actor`. Partner contributions never inflate Ayyappan's totals.
Also shows cash activity, add-fund form, opening cash setup.

---

## Cash Tracking

Dual-ledger system: **Managed cash** (pool held/controlled by Ayyappan) and **Personal cash** (Ayyappan's own wealth).

Each `cash_movement` has `managed_in_paise` / `managed_out_paise` and per-party `cash_allocations` (owned delta + managed delta).

Movement kinds: `OPENING`, `ADD_FUND`, `LOAN_OUT`, `PARTNER_CASH`, `COLLECTION`, `RECEIPT_REVERSAL`, `PARTNER_PAYOUT`, `CORRECTION`.

Cash tracking starts with a one-time `cash_cutover` record. Loans before the cutover date are excluded. Creating or editing a loan calls `postLoanCash`; confirming a receipt calls `postReceiptCash`. Deleting a loan/receipt calls `reverseCashSource`.

Joint loan funding asks how each partner paid (NEW_HELD = partner handed cash to Ayyappan; ALREADY_HELD = Ayyappan already held it; DIRECT = paid directly, bypass managed pool).

---

## Cheque Workflow

One `PENDING` cheque is auto-created per installment when a self-managed loan is saved.
This represents the post-dated cheque from the borrower — not proof of physical presentation.

**Today's Cheques** (`#/cheques/today`) — read-only deposit worklist with date-range calendar picker and PDF download.
**Yesterday's Cheques** (`#/cheques/yesterday`) — confirm bank result: Passed or Bounced.
- **Passed**: creates a confirmed receipt, reduces loan balance.
- **Bounced**: leaves balance open.

Confirmed results cannot be reversed via the cheque UI. Receipt reversal requires a separate reversal record.

---

## API Routes (server.prisma.ts)

All writes require `x-csrf-token` header and an `idempotency-key` UUID header.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/me` | Auth check / setup detection |
| POST | `/api/setup` | First-time admin creation (loopback only) |
| POST | `/api/login` | Sign in |
| POST | `/api/logout` | Sign out |
| GET | `/api/external-managers` | List Ganesh / True Finance |
| GET/POST | `/api/parties` | Directory |
| GET/PATCH/DELETE | `/api/parties/:id` | Directory record |
| GET/POST | `/api/accounts` | Loan list / create |
| GET/PATCH/DELETE | `/api/accounts/:id` | Loan detail / edit / delete |
| POST | `/api/accounts/:id/fund` | Confirm funding date |
| PATCH | `/api/accounts/:id/status` | Change loan status |
| GET | `/api/cheques` | Cheque lists (view param: today/yesterday/older/followup/upcoming) |
| GET | `/api/cheques/today.pdf` | Deposit worklist PDF |
| POST | `/api/cheques/:id/result` | Confirm Passed or Bounced |
| POST | `/api/accounts/:id/receipts` | Record payment |
| POST | `/api/receipts/:id/reverse` | Reverse payment |
| POST | `/api/accounts/:id/distributions` | Record investor payout (External) |
| GET | `/api/dashboard/business` | Business dashboard data |
| GET | `/api/dashboard/business/analytics` | Reporting-period analytics |
| GET | `/api/dashboard/personal` | Personal finance dashboard data |
| GET | `/api/cash` | Cash summary |
| POST | `/api/cash/opening` | Set opening cash position |
| POST | `/api/cash/funds` | Add cash fund |
| GET | `/api/accounts/:id/schedule.pdf` | Borrower repayment schedule PDF |
| POST | `/api/schedule/preview` | Preview installment schedule |
| GET | `/api/audit` | Audit log (last 100) |

---

## Auth & Security

- Cookie-based sessions (`HttpOnly`, `SameSite=Strict`, 7-day expiry). Session token hashed with SHA-256 in DB.
- Passwords hashed with `scrypt` (salt:hash format).
- CSRF: every mutating request must supply `x-csrf-token` matching the session.
- Origin check on all non-GET requests.
- Rate limiting: 5 failed login attempts → 15-minute lockout per IP.
- Server binds to `127.0.0.1` only. Not ready for public hosting.
- CSP header set on all responses.
- Session cache (2-min TTL) in memory to reduce DB queries.

---

## Development

```bash
cd finance
npm install
# Set DATABASE_URL in .env (Supabase session pooler URL)
npm run dev        # start watched server at http://127.0.0.1:3000
npm test           # domain/unit tests (no DB)
npm run typecheck  # TypeScript check
npm run db:deploy  # apply Prisma migrations
npm run db:generate # regenerate Prisma client after schema change
```

Test files using real DB (require `DATABASE_URL`):
```bash
npm run test:postgres:current  # integration tests against current DB
```

**Sample data**: The live database contains 6 sample loans and a sample opening balance for design testing. These are **not** real records. `node scripts/seed-design-cash.ts --replace-test-records` replaces them (keeps the login).

---

## Development Rules

1. **Preserve existing data**. Never drop tables or delete records without explicit confirmation.
2. **All amounts in integer paise**. No floating point for money. Use `BigInt` in TypeScript, `BIGINT` in DB.
3. **Transactional writes**. Every multi-table write must use `transaction(db, async () => {...})` with `Serializable` isolation.
4. **Idempotency**. All `POST`/`PATCH`/`DELETE` routes use `idempotent()` wrapper.
5. **Audit every write**. All service-layer writes must call `audit(actor, entity, id, action)`.
6. **No external manager confusion**. Ganesh = `OWN_STAKE_EXTERNALLY_MANAGED` (personal stake). True Finance = `MANAGED_POOL`. Both are `EXTERNAL` type. Arrangement is derived from manager ID via `externalManagerRule()`.
7. **Dashboard scope**. Business Dashboard = SOLO + JOINT only. Personal Dashboard = Ayyappan's share across all types.
8. **Contributions reconcile exactly**. Sum of contributor shares must equal `face_paise` (FACE_SHARE basis) or `net_paise` (NET_CASH basis). Use `allocate()` for paise-accurate splits.
9. **Face value = sum of installments**. All installment amounts must sum exactly to `face_paise`.
10. **Cheques are auto-created**. When saving a self-managed loan's schedule, one PENDING cheque per installment is inserted. Do not create or delete cheques manually outside this flow.
11. **External loans have no cheques or borrower schedule**. `classifyAccount` enforces this.
12. **No WhatsApp automation**, no compulsory External cheque schedules, no complex transaction ledgers.
13. **Frontend is vanilla JS**. No React, no bundler. Keep changes in `public/app.js` and the CSS files. The app is a single HTML page with hash routing.

---

## Important Files

| File | Role |
|---|---|
| `server.prisma.ts` | Active HTTP server and all API routes |
| `src/service.prisma.ts` | Main business logic (create/edit/delete loans, receipts, dashboard) |
| `src/cash.prisma.ts` | Cash movement ledger |
| `src/business-analytics.ts` | Reporting-period analytics and profit forecast |
| `src/external-managers.ts` | Ganesh / True Finance manager rules |
| `src/domain/money.ts` | `calculateLoan`, `allocate`, `contributions` — pure maths |
| `src/domain/accounts.ts` | `classifyAccount` — validates loan type + arrangement |
| `src/domain/schedule.ts` | Installment schedule generation and date arithmetic |
| `src/prisma-db.ts` | Prisma wrapper (`one`, `all`, `run`, `transaction`) |
| `src/pdf.ts` | Simple text-stream PDF generator |
| `src/cheque-pdf.ts` | Cheque deposit worklist PDF |
| `prisma/schema.prisma` | Authoritative database schema |
| `public/app.js` | Entire frontend (SPA, vanilla JS) |
| `public/index.html` | HTML shell |
| `data/finance.sqlite` | Old SQLite backup — historical reference only, not in use |
| `server.ts` | Old SQLite server — not in use |
| `src/db.ts` | Old SQLite DB module — not in use |
