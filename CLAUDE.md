@claudevouch.md

# CLAUDE.md — Vouch

Lending-management app for money lenders in India (Vouch). It began as one family's private app; nothing about a lender's people (owner, partners, borrowers) is in code.
Tracks loans, repayments, cheques, partner shares, cash balances, loan documents and a small staff team.

---

## Architecture

**Stack**: Node.js ≥24 (ESM, TypeScript run directly — no build step), PostgreSQL (Supabase hosted) reached through `pg` — no ORM — and a vanilla `node:http` server.

**Active server**: `server.prisma.ts` (the name is historical — there is no Prisma in it). Run with `npm run dev` (watch) or `npm start`.
**Legacy, do NOT use**: `server.ts`, `src/db.ts`, `src/service.ts`, `data/finance.sqlite` (old SQLite version), `src/prisma-db.ts`, `prisma/` and `src/generated/prisma/` (Prisma, replaced by `src/database.ts`).

**Frontend**: single-page app in `public/app.js` served at `/app` (`public/index.html`) — vanilla JS, hash routing (`/app#/page`), no framework, no bundler. `/` is the static Vouch home page (`public/home.html` + `home.css`, no scripts).
CSS: `styles.css` (global), `design.css` (cards/layout), `dashboard.css`, `today.css`, `yesterday.css`, `new-loan.css`, `responsive.css`, `settings.css` (setup / Business settings form).

**Data layer**: `src/database.ts` — `one`, `all`, `run`, `transaction` over a `pg` pool. Write transactions use `Serializable` isolation. `?` placeholders are rewritten to `$1, $2, …`.

### One website, many lenders
Every lender's data lives in the same tables, kept apart by **PostgreSQL row-level security**, not by `WHERE business_id = ?` in the queries:

- The server connects as `vouch_app`, a role with **no BYPASSRLS**, so the policies actually apply to it. (The `postgres` role bypasses them — never point the app at it.)
- `withBusiness({businessId, userId}, fn)` leases one connection for the request and sets `app.business_id` on it; `vouch.current_business()` reads that, and every policy compares against it. The connection is pinned for the whole request, which is why the app no longer uses an ORM adapter.
- Each lender table's `business_id` **defaults to `vouch.current_business()`**, so an INSERT cannot get it wrong, and `WITH CHECK` refuses a row naming another lender.
- A query outside any context **throws**. `withoutBusiness` is for sign-in only (finding a session by its token, and a membership by its user, before the lender is known); `adoptBusiness` sets the lender mid-transaction while a business is being created.
- `users`, `sessions`, `businesses` and `business_members` are reached before the lender is known, so they carry a permissive policy instead. **Filter those by `currentBusinessId()` yourself.**
- The query cache keys on the lender, so one lender's totals can never be served to another.

`tests/tenant-isolation.test.ts` holds this down: reads, writes, defaults, forged ids, nested contexts and policy coverage.

**Domain logic** (pure, no I/O):
- `src/domain/money.ts` — `calculateLoan`, `applyMediatorCommission`, `allocate` (largest remainder), `contributions`
- `src/domain/accounts.ts` — `classifyAccount` (validates type/arrangement combos)
- `src/domain/schedule.ts` — `scheduleByCount`, `scheduleByAmount`, `manualSchedule`, `scheduleDates`
- `src/domain/outstanding.ts` — `ownShareOf`, `buildOutstanding`, `parseOutstandingSections`, `parseMonthRange` (Personal "Outstanding Amount")
- `src/domain/loan-edit.ts` — `loanTermChanges` (what an Edit Loan request really changes), `hasActivePayments`
- `src/domain/document-processing.ts` — `compressImage` (sharp → WebP q85, max 2000px), `compressPdf` (signed PDFs left untouched)
- `src/domain/late-cheques.ts` — `checkLateDate`, `countedCheques` (Late rows never counted), `lateLabel`, `lateOutcome`

**Service layer**:
- `src/service.prisma.ts` — loans, parties, contacts, receipts, cheques, dashboards, collections forecast, Late cheques, documents, Google login, employees
- `src/cash.prisma.ts` — cash movement ledger
- `src/activity.ts` (query) + `src/domain/activity.ts` (pure mapper) — Activity page feed from `audit_events`
- `src/loan-list.ts` — shared loan-list rows (All Loans and borrower/partner page), late installments and `lateChequeHistory`
- `src/business-analytics.ts` — business reporting period, profit forecast, partner breakdown
- `src/personal-analytics.ts` — personal dashboard analytics
- Through partners: any partner a Through loan goes through (`loans.through_partner_id`); no fixed list, no env keys. `listThroughPartners()` in `src/service.prisma.ts`, `throughArrangement()` in `src/domain/accounts.ts`.
- `src/owner-party.ts` — `getOwnerPartyId()`: the ONE place that resolves whose money this is
- `src/document-storage.ts` — Supabase Storage upload/delete/signed URL
- `src/auth/` — `google.ts` (ID-token verify), `roles.ts`, `permissions.ts` (page/action map)

**Reports**: `src/pdf.ts` (text-stream PDF), `src/cheque-pdf.ts` (deposit worklist), `src/schedule-pdf.ts` (borrower repayment schedule, pdf-lib).

---

## Database Schema

Schema: `db/vouch-schema.sql` (the authoritative file; applied by `npm run db:setup`). Everything lives in the `vouch` schema.

All money is **integer paise** (`BIGINT`; ₹1 = 100 paise). Dates are real `date` columns that arrive as `YYYY-MM-DD` strings; timestamps are `timestamptz` that arrive as ISO strings — `src/database.ts` installs the type parsers that keep both shapes.

Every lender table has `business_id`, and child rows carry composite foreign keys `(business_id, id)`, so a row can never point at another lender's parent. Ids are `uuid`.

| Table | Purpose |
|---|---|
| `parties` | Borrowers, partners/investors, managers, organisations. `roles` comma-separated; `kind` PERSON/ORGANIZATION; `organization_id` links a person to a company. `is_owner` = the business owner (partial unique — at most one row ever). |
| `party_contacts` | Labelled phone numbers per party (`party_id`), one marked primary. |
| `loans` | Loans (was `accounts`; the partner it goes through is `through_partner_id`). `type` SOLO_SELF_MANAGED / JOINT_SELF_MANAGED / EXTERNAL; `arrangement` NONE / OWN_STAKE_EXTERNALLY_MANAGED / MANAGED_POOL. Stores `face_paise`, `interest_paise`, `net_paise`, `commission_percent`, `commission_paise`, `mediator_name`, `contact_name`. |
| `contributions` | One row per person per loan: `input_basis` (FACE_SHARE/NET_CASH), `entered_paise` (what was typed), `face_paise` (share of loan amount), `net_paise` (cash given), `profit_paise` (interest share). All three are always stored, whatever the basis. |
| `installments` | Schedule rows (`sequence_no`, `due_date`, `amount_paise`, `manually_overridden` — a boolean now). |
| `installment_decisions` | External-loan only: an installment marked CANCELLED (no money expected). |
| `receipts` | Payments. `reversal_of` links a reversal to the original. |
| `cheques` | Self-managed loans only. One per installment, plus a new one each time a late cheque is given a new date (`replaces_cheque_id` → the late one; at most one follow-up each). The installment's **current cheque** is the one nothing replaces (`CURRENT_CHEQUE(alias)` in `service.prisma.ts`); older ones are locked references. PENDING → PASSED / LATE, or SET_ASIDE while the installment is paid in parts. `late_marked_on` = the day Late was pressed (kept as history; also set on older cheques that bounced and were later passed). |
| `bounce_reminders`, `notifications` | **Unused since Late replaced Bounced** (migration `20261216_cheque_late`). Old rows are kept; the app neither reads nor writes them. |
| `distributions` | Payouts to partners (External loans). |
| `loan_documents` | Metadata for files in Supabase Storage (original vs stored size, category AGREEMENT/CHEQUE/BORROWER_DOCUMENT/OTHER). |
| `cash_cutovers`, `cash_movements`, `cash_allocations` | Cash ledger (see Cash Tracking). One cutover per lender, keyed by `business_id` — there is no `id=1`. |
| `users` | A person who signs in: `email`, `google_sub`, `name`. One row per person **across the whole product** — no role, no password. |
| `businesses` | One lender: `name`, `logo_path`, `solo_enabled` / `joint_enabled` / `through_enabled`, `status`. This row *is* the lender. |
| `business_members` | Who may use a lender, and as what: `role` (OWNER/ADMIN/EMPLOYEE), `allowed_pages`, `allowed_actions`, `invited_at`, `revoked_at`. One person can belong to several lenders. |
| `sessions` | Login sessions (7-day expiry, token hashed SHA-256). `business_id` is **nullable**: signed in, but no lender chosen yet. |
| `audit_events` | Immutable log of every write (`user_id` = who acted). |
| `request_keys` | Idempotency cache (one row per write key per user per lender). |
A lender's name and loan-type switches are columns on its `businesses` row; there is no `business_settings` table any more. No `businesses` row for your session = not set up.

Changing the schema means editing `db/vouch-schema.sql`. `npm run db:setup` applies it, creates the `vouch_app` role if it is missing and writes `VOUCH_DATABASE_URL` to `.env`; it **refuses to rebuild a schema that holds any rows**, and never changes an existing role’s password. See `docs/postgres-backup-and-migrations.md` for backups.

---

## Loan Types

UI labels: **Solo**, **Joint**, **Through** (shown as a bright green badge next to the Loan Amount in the Add Loan summary).

### 1. Solo (`SOLO_SELF_MANAGED`, arrangement `NONE`)
The owner funds 100% and collects. One contributor (the owner). Needs a borrower and a schedule; one cheque per installment.

### 2. Joint (`JOINT_SELF_MANAGED`, arrangement `NONE`)
The owner and one or more partners co-invest; the owner collects. Needs a borrower, at least one partner and a schedule. The owner always gets the remainder.

### 3. Through (`EXTERNAL`)
The owner lends through a partner who collects (**Goes through**, stored in `manager_id`). Any active partner (roles INVESTOR or MANAGER, the Partners tab) can be picked; they never put money in on that loan. Partners who *do* put money in are optional rows, exactly like Joint (basis switch, equal auto-split, owner gets the remainder). The arrangement is derived, never typed (`throughArrangement`): no money partners → `OWN_STAKE_EXTERNALLY_MANAGED`; one or more → `MANAGED_POOL`. Edit Loan re-derives it when partners change (contributor locks still apply). The loan page shows "You + N partners" under the header (`.loan-detail-owners`) and loan-list rows show it under the Through pill (`poolOwnersTag`, from `partner_ids`). A Through loan with partners' money has a **My share / Whole loan** switch on the loan page (My share first; figures from the owner's contribution row: face, cash, interest, collected).

Through loans: schedule optional, **no cheques**. The borrower schedule PDF works for any loan with a schedule. Installments are marked on the loan page: **Passed** opens an inline *Received on* date (default today, not future, not before the loan date) and records a receipt for the remaining amount on that date; a paid installment shows "Received DD MON YY" next to Paid (`received_on` in `accountView`), and on a Passed one that tag is a button to change the date (see **Received date** under Cheques; works the same for every loan type); **Cancelled** writes an `installment_decisions` row (undoable). **Undo Passed** (⋯ menu, same rule as cheques: Owner/Admin or `edit_finalized_records`; `undoInstallmentPassed`, `POST /api/installments/:id/undo-passed`) reverses the installment's non-part payments and their cash, keeps part payments, and reopens a loan that completed (Active or Completed loans only).

Any unpaid, not-cancelled installment of an Active loan can have its due date moved (`setInstallmentDate` enforces it); its current cheque's `scheduled_date` follows. A late cheque cannot move (give it a new date instead); moving a new date changes only that cheque, never the agreed `due_date`, and it must stay after the late cheque's date. Through Passed / Cancelled also needs an Active loan.

---

## Financial Calculations

### Upfront interest
Interest is **deducted up front**, never added. The borrower repays the full loan amount.

```
interest = face × rate%          (half-up to the paisa)
net      = face − interest       (cash the owner + partners lay out)
```
Example: ₹25L at 17% → interest ₹4,25,000 → cash given ₹20,75,000 → borrower repays ₹25,00,000.

### Mediator (optional, any type)
```
mediator amount = face × mediator%
amount to borrower = net − mediator amount
```
The mediator is paid out of the cash laid out; **profit stays the full interest** and `net_paise` is unchanged. Rejected if the mediator amount ≥ net. See `applyMediatorCommission`.

### Contributor split — `contributions(loan, basis, entries)`
Partners' amounts can be entered two ways (`input_basis`):
- **`FACE_SHARE` — "Share of loan amount"** (default on Add Loan). Entries sum to `face`. Matches how loans are noted: 25L = owner 20L + a partner 5L.
- **`NET_CASH` — "Cash given"**. Entries sum to `net`. All loans entered before Nov 2026 use this.

Either way, interest is split **in proportion to the entries** with `allocate()` (largest remainder, ties broken by party id) so shares reconcile to the exact paisa, then:
```
FACE_SHARE: face share = entry,          cash = entry − interest share
NET_CASH:   cash       = entry,          face share = entry + interest share
```
Worked example (25L @ 17%, FACE_SHARE): owner 20L share → ₹16,60,000 cash, ₹3,40,000 interest; partner 5L share → ₹4,15,000 cash, ₹85,000 interest.

The owner's entry is always `expected − sum(partner entries)` and must be > 0.

### Add Loan form behaviour (`public/app.js`)
- **Partners enter** switch (`#basis`): Share of loan amount / Cash given. Flipping it rescales typed amounts with `convertShare()` (half-up).
- New partner rows auto-fill an **equal split** with the owner (1 partner = half, 2 partners = thirds) and keep recalculating as loan amount/rate change, until the user types in that box (`data-auto` flag).
- Each row and the owner's remainder (shown as "You") show "Loan ₹X · Cash ₹Y · Interest ₹Z". This is a display estimate; the server's `allocate()` result can differ by a paisa.

### Editing contributors
Edit Loan opens in the loan's stored basis with `entered_paise` values; its switch rescales using the saved face/net. The server only switches basis when new partner amounts are sent (`updateAccount`): otherwise old entries are reused with their stored basis. Contributors cannot be edited after a distribution, and financial terms are locked once payments or cheque results exist. The form sends every field back, so `updateAccount` decides what changed by comparing values (`loanTermChanges` in `src/domain/loan-edit.ts`), never by what was sent; "paid" means a receipt that has not been reversed (`hasActivePayments`). Edit Loan disables the locked fields instead of letting the save fail.

### Cash and contributions
`postLoanCash` always uses `contributions.net_paise` (actual cash), so the basis never affects the cash ledger.

### Account reference
`LN{MON}{day}-{sequence}`, e.g. `LNNOV9-1` for the first loan agreed 9 Nov.

---

## Dashboards

### Business (`#/business`, `/api/dashboard/business`)
**SOLO + JOINT only.** Cheque operations (today / yesterday / older pending / Late with no new date / follow-up / upcoming 7 days), reporting-period analytics, partner breakdown, profit forecast, managed cash.
**Collections forecast** (`/api/dashboard/collections-forecast`): always exactly 10 days (today + 9) of pending cheque amounts on active self-managed loans, net of partial payments; `/collections-forecast/:date` gives the per-loan detail.

### Personal (`#/personal`, `/api/dashboard/personal`)
**The owner's own share across all three types**, from `contributions` filtered to the owner party — partner money never inflates their totals. Also cash activity, add-fund, opening cash, personal statement PDF. The **My Investments** table shows the first 10 loans with a *Show all N loans* button; search looks through every loan.

**Outstanding Amount** (KPI card, replaced "Invested This Period"; click opens the panel): the owner's share of what borrowers still owe, Active + Defaulted loans. Per loan (`ownShareOf` in `src/domain/outstanding.ts`): due = face − Cancelled Through installments; due and money received are each split by contribution `face_paise` with `allocate()`, so **my share = received + owed** to the paisa (Solo / own-stake Through = 100%, Joint / pool = the owner's part only). Sections Solo · Joint · then one "Through · <partner>" per Through partner (by name, keyed by their party id; `section.through`). Two views (`view=detailed|short`, Detailed default): **Detailed** lists each section's parties (party name · outstanding; a borrower's loans added together, grouped by company when the borrower belongs to one; `section.parties`) with a subtotal, then Overall; **Short** gives only each type's total and the grand total. Filters: loan-type chips (at least one on) and All loans / loans started between two months (`agreement_date`). Every Through section shows three columns, Total · Your share · Partners' share (`loanOwed` on parties and sections; partners' = total − yours), on the page and PDF; its Overall line adds only your share, with the three figures in a note under it. Through loans with no receipts are flagged "No collections recorded". `GET /api/dashboard/personal/outstanding[.pdf]?only=solo,joint,<partnerId>,…&from=YYYY-MM&to=YYYY-MM` (unknown keys ignored, none = all` (`src/outstanding.ts`, PDF `src/outstanding-pdf.ts`).

---

## Cash Tracking

Two views: **managed cash** (held/controlled by the owner, including partners' money) and **owned cash** per party.
Each `cash_movement` has managed in/out; `cash_allocations` hold per-party owned and managed deltas.
Kinds: `OPENING`, `ADD_FUND`, `LOAN_OUT`, `PARTNER_CASH`, `COLLECTION`, `RECEIPT_REVERSAL`, `PARTNER_PAYOUT`, `CORRECTION`.

Starts at a one-time `cash_cutover`; loans dated before it are ignored. Loan create/edit → `postLoanCash` (edit reverses the old one first); receipt → `postReceiptCash`; deletes → `reverseCashSource`.
Add Loan / Edit Loan keep these questions in the form but **hidden** (`.cash-choice.hide`), so their defaults are always sent: where the owner paid from (`MANAGED` cash for lending, default / `OUTSIDE` personal cash) and how each partner paid: `NEW_HELD` (gave cash to the owner, default), `ALREADY_HELD` (the owner already held it), `DIRECT` (paid borrower/manager directly, bypasses managed cash). Edit keeps a loan's stored choices.

---

## Cheques and Late cheques

Saving a self-managed loan's schedule auto-creates one `PENDING` cheque per installment (the borrower's post-dated cheque, not proof of deposit).
- **Cheque Schedule** (`#/cheques/today`): read-only deposit worklist, date-range picker, PDF. The PDF lists **every** cheque in the dates by default (`chequeList('schedule')`: any result, Active + Completed loans, no status column); the **Skip marked cheques** checkbox adds `pending=1` for the unmarked-only worklist (the PDF then carries a small "Cheques marked are skipped" note). Layout: title `CHEQUE SCHEDULE NOV29-DEC5`, "Total no of cheques", and the S.No / Party Name / Amount headings on page 1 only; one light-blue bar per date with its count and total; rows show a running S.No, the party name with "3|10" (installment of count), and the amount without "INR"; TOTAL at the end. A **LATE** cheque in the dates stays on its own date, muted, with "Late -> 5 DEC" or "Late - no date yet", no S.No, and is left out of the day count/total, "Total no of cheques" and TOTAL (`countedCheques`); its new date shows normally on that day. The page (`view=today`) does the same ("Late → 5 DEC", row `today-late-row`); with Skip marked the PDF drops Late rows entirely.
  - **My collections** tab (`#/cheques/today?tab=collections`, `src/expected-collections.ts`): everything due in a date range (default today + 6), grouped by date. Each day lists Solo / Joint cheques, then one section per Through partner (by name, keyed by party id), each with a subtotal, then the day's total. An Overall block at the end gives section totals and the grand total. No phone column; rows read "AB Traders 3|5" (installment 3 of 5, muted). Through rows show the remaining amount and skip Cancelled or fully paid installments. Solo / Joint rows show the full cheque amount, except a part-paid installment (cheque `SET_ASIDE`) whose due date is in range: it shows the remaining amount with "₹X paid". After the Overall block, **Yet to collect** lists part-paid installments due *before* the range that are still short (any type, remaining amount); it is never added to the totals (`yetToCollect` in the report, page and PDF). PDF: `/api/cheques/expected.pdf`. A **Show** filter at the top (Solo / Joint plus one button per Through partner, all on by default, at least one stays on) narrows both the page and the PDF via `only=self,<partnerId>,…` (`src/domain/collections-filter.ts`); omitted or unrecognised means all.
  - **Pending** tab (`#/cheques/today?tab=pending[&partner=<id>]`, `src/through-pending.ts`, grouping in `src/domain/through-pending.ts`): Through installments past due and unpaid (due before today, remaining > 0, not Cancelled; loans Active / Defaulted / Stopped paying), one Through partner at a time (picker; missing or unknown = the first by name), grouped by party (company if the borrower belongs to one). Each party gets a table with its total; S.No is the installment's own number in its loan and the date carries "3|10" (PDF); the page shows S.No · Due date · Day · Amount (remaining, "₹X paid" on part-paid rows) in orange like the Pending pill. PDF: `/api/cheques/pending-through.pdf?partner=` (`pendingInstallmentsPdf` in `src/schedule-pdf.ts`), styled like the loan page Installment Details table (S.No · Date · Installment Amount · Remaining on Installment · Status with an amber Pending / Part paid badge), not the yellow boxed repayment-schedule table.
- **Yesterday's Cheques** (`#/cheques/yesterday`, also older / follow-up lists): **Passed** → confirmed receipt, balance reduced. **Late** → opens an inline, optional *New date*; balance stays open.
- **Late replaced Bounced** (migration `20261216_cheque_late` turned every BOUNCED cheque into LATE). There are no reminders, no bell and no notifications any more; what matters is that the cheque did not come in on its date, when it is coming instead, and a record of that against the borrower.
- **Marking Late** (`markChequeLate(id, actor, newDate?)`, `POST /api/cheques/:id/late` `{newDate?}`, `cheques` + `confirm_cheque_result`): the current, PENDING cheque of an unpaid installment on an Active loan; a cheque **not due yet can be marked too**. One transaction: cheque → `LATE`, `late_marked_on` = today; with `newDate` (must be after the cheque's own date, `checkLateDate`) a follow-up PENDING cheque for the amount still open is inserted (`replaces_cheque_id`), exactly like a New date. Audit `cheque.late_marked` ("old -> new" or "no date yet"). `POST /api/cheques/:id/result` now accepts only PASSED.
- **A late cheque is a locked reference.** No Passed, part payments or date change on it. With no date yet the loan page shows "Late · no date yet · marked 1 DEC 26" and **＋ New date** (`addRedeposit`, `POST /api/cheques/:id/redeposit` `{date}`, date after the late cheque's date): a new PENDING cheque for the same installment, shown as a ↳ row under the late one (reference row "Late · marked 1 DEC") and acting like any installment: date edit, Passed / Late, part payments, multi-select, worklists, forecast, My collections. It can be Late again (another new date). The installment total never changes. **✕ Remove date** (`removeRedeposit`, `POST /api/cheques/:id/remove`) takes back a new date with nothing recorded. Follow-up lists and the Business dashboard ("Late (no new date)") count only Late cheques with no new date. Older data: a cheque marked Late (was Bounced) and then passed or part-paid shows "Late earlier"; Undo Passed returns it to LATE and clearing its parts returns it to LATE (`late_marked_on`).
- **Borrower page / directory**: every cheque ever marked Late is history (`late_marked_on IS NOT NULL`, even when its new date was paid): directory column *Late Cheques*, borrower page metric *Late cheques* and a list Loan · Cheque date · Marked late · New date · Outcome (Paid / Pending / No date yet; `lateChequeHistory` in `src/loan-list.ts`, `lateCheques` from `/api/parties/:id/loans` and `/profile`). Shown, never acted on.

**Part payments** (`savePartPayments`, `POST /api/installments/:id/part-payments`): an installment can be paid in pieces from a panel (S.No · Date · Amount) on the loan page. Each piece is an ordinary receipt with `method='PART'`; the panel saves the whole list at once (unchanged rows kept, changed/removed rows reversed — needs `reverse_receipt` or Owner/Admin). While part payments exist the installment's cheque is `SET_ASIDE`, so it drops off every cheque worklist and the forecast; removing the last one (or reversing it from Receipts) puts it back to `PENDING`. Part mode only touches the current cheque. Not allowed on a Late cheque (give it a new date and pay that one in parts) or a Passed cheque (undo first), a Cancelled installment, or one already paid another way. UI: the part-payment icon shows only on the earliest open installment; others via ⋯ → *Part payment…*; a part-mode row shows a progress bar (amber part-paid, green "Paid in parts", red past due and short) instead of its buttons.

**Select several installments** (loan page → ⋯ → *Select installments…*, needs `confirm_cheque_result` or Owner/Admin): checkboxes appear on every pending, unpaid current cheque (future ones too) and a bar gives **✓ Passed** / **Late** (with one optional new date for all) for all ticked at once (`confirmChequeResults`, `POST /api/cheques/results` `{chequeIds,status,receivedDate?,newDate?}`, status PASSED or LATE, one loan, all or nothing; the new date must be after every selected cheque's date). `confirmChequeResult` / `markChequeLate` refuse any result on a loan that is not Active, so every route shares those rules.

**Close loan (paid early)** (loan page → ⋯, Solo / Joint, Active, needs `confirm_cheque_result` or Owner/Admin): `closeLoan`, `POST /api/accounts/:id/close` `{receivedDate}` (≤ today; receipts get method `EARLY_CLOSE`, a label only). Every open installment gets a receipt for its remaining amount on that date: a pending unpaid cheque becomes PASSED (linked receipt, so ⋯ Undo Passed still works); a late one (no date yet) stays as the reference and gets a new date on the payment date, already PASSED; a part-paid one gets a final `PART` receipt. Then the loan is COMPLETED (audit `account.closed_early`). Undoing a Passed cheque or reversing a receipt on a COMPLETED loan sets it back to ACTIVE automatically (`reopenIfCompleted`).

**Auto-complete**: an Active loan becomes COMPLETED as soon as nothing is left to collect (received ≥ loan amount − Cancelled Through installments), whichever way the last money came: Passed (single or bulk), part payments, Through Passed / Cancelled, or a recorded payment (`completeIfSettled`, audit `status_changed`). Undo Passed, a receipt reversal or undoing a Cancel reopens it only if something is owed again (`reopenIfCompleted`; undoing a Cancel is allowed on a COMPLETED Through loan for that reason). Defaulted loans are never completed automatically. `scripts/complete-settled-loans.ts [--apply]` completed the loans that were already fully paid before this rule.

**Received date** (every loan type, loan page): **✓ Paid / Passed** on a cheque, **✓ Passed** on a Through installment, and the bulk Passed bar all ask for *Received on* (default today; `receivedOn()`: never future, never before the loan date when chosen). `confirmChequeResult` / `confirmChequeResults` take `receivedDate` (receipt date and `result_confirmed_on`; Yesterday's Cheques still sends none = today). Paid / Passed rows show "Received DD MON YY" (`received_on` in `accountView` = latest active receipt date); on a Passed installment the tag is a button to change it (`setInstallmentReceivedDate`, `POST /api/installments/:id/received-date`, Owner/Admin or `edit_finalized_records`, Active/Completed loans): `moveReceiptDate` reverses the payment on its old date and records it again on the new one (same amount, method, cash destination, no status churn); a cheque is relinked to the new receipt and its `result_confirmed_on` follows. Part payments change dates in their panel.

**Undo a mistaken result**: loan page → ⋯ menu → *Undo Passed / Late* (only shown when a cheque has a result and the user is Owner/Admin or has `edit_finalized_records`). `resetChequeResult` puts the cheque back to PENDING; for Passed it also reverses the receipt and its cash (back to LATE instead if it had been marked Late first, older data); for Late it clears `late_marked_on` and removes its new date if that has nothing recorded (otherwise undo the new date's result/parts first). The cheque worklists themselves never show an undo button — keep it in the ⋯ menu.

---

## Activity and Borrower / Partner pages

- **Activity** (`#/audit`, `audit` permission): one month of `audit_events` grouped by India-time day. Opens on *Money received* (cheques passed + payments recorded); *Loans added* lists only `account.created` events (`isLoanAdded`) with each day's loan count and total loan amount (removed loans struck through, not counted); *All* is the optional view. A passed cheque is listed once; undone, reversed and removed records are struck through and excluded from day totals. "Removed since" also covers cheques and installments replaced when a loan's schedule is edited. `cheque.late_marked` (and older `bounced_confirmed`) read "Cheque late"; Late records no money, so it is not counted.
- **Borrower / partner page** (`#/parties/:id`): standing badge and their loans in the All Loans row format. Partners see their own **Amount invested** (`contributions.net_paise`) and **Profit** (`profit_paise`, expected interest share) across the listed loans; borrowers see full-amount totals. Borrowers also see late installments (past due, unpaid, not cancelled, loan not completed; "Cheque late" when one of its cheques was marked Late) and their Late cheques history (see Cheques and Late cheques). Partners see no late payments; they get **Through** / **Joint** filter buttons (click again to show all) that also filter the totals.

---

## Home page and business setup (Vouch)

- `/` serves the public home page (what Vouch does, **Start** / **Open my account** → `/app`). `/app` (and `/app/`) serves the app; asset paths stay absolute. Login is unchanged.
- `/api/me` adds `businessConfigured`, `businessName`, `loanTypes` (`src/business-settings.ts`, cached with the query cache). While `businessConfigured===false`, `route()` shows the **setup screen** (`setupPage`) instead of any page: Owner/Admin fill Business name (1–80 chars) and tick loan types (Solo / Joint / Through, all ticked by default, the last one cannot be unticked); **Next** saves and opens the Business dashboard. An Employee sees "Your business is not set up yet. Ask the owner." Only an explicit `false` shows setup, so a missing field (old server, UI test fakes) never does.
- **Business settings** (`#/settings`, Management nav, Owner/Admin only): the same form (`settingsFormHtml` / `wireSettingsForm`). `PUT /api/settings` validates with `parseBusinessSettings` (`src/domain/business-settings.ts`), upserts row 1 in a transaction, audits `business_settings.updated` (fixed entity id `BUSINESS_SETTINGS_ENTITY_ID`).
- The sidebar brand shows `businessName` (falls back to Vouch). A switched-off type is only hidden in Add Loan (`applyLoanTypeSettings`, moves the selection to the first type still on); the server still accepts every type, and existing loans of that type keep working and stay in every list and report. Edit Loan never changes a loan's type.

---

## Documents

Uploaded per loan (`/api/accounts/:id/documents`, multipart via busboy, size limit `FINFAM_MAX_DOCUMENT_MB`). Images are compressed to WebP, PDFs compressed unless digitally signed. Files go to Supabase Storage bucket `FINFAM_DOCUMENTS_BUCKET` (default `loan-documents`); downloads use short-lived signed URLs.

---

## Auth, Roles and Permissions

- **Google Sign-In** (`POST /api/auth/google`) is the main login. A user must already exist by email (invited); the first Google login binds `google_sub`. Revoked users are refused.
- **Password login and `/api/setup` are gone.** There is no `password_hash` column and no first-user bootstrap: anyone who signs in with no lender yet gets the setup screen and creates one.
- **`POST /api/auth/test`** signs in as `test-user@vouch.local` with no Google account — **local development only**, while Google sign-in is parked.
- **Signing up** = `PUT /api/settings` with no lender yet: it creates the `businesses` row, an OWNER `business_members` row, this lender’s `is_owner` party, and points the session at it. A session with no lender can reach **only** logout and that one route.
- **Roles live on the membership, not the user** (`business_members.role`): the same person can be OWNER of their own lender and EMPLOYEE at another. `src/auth/roles.ts`: OWNER > ADMIN > EMPLOYEE. Owner and Admins can do everything. Employees only get the pages/actions ticked for them.
- **Permission map** (`src/auth/permissions.ts`) is the single source of truth: every API route maps to a page key (and optionally an action key), or to `authenticated` (any signed-in user) / `owner_admin` (Owner or Admin only). Unknown routes are denied. Add new routes here.
  - Pages: `business_dashboard, personal_dashboard, loans, receipts, cheques, distributions, parties, documents, cash, audit, employees` (`notifications` was removed with the bell)
  - Actions: `delete_account, delete_party, reverse_receipt, confirm_cheque_result, record_distribution, delete_document, edit_finalized_records`
  - Frontend buttons use `canDo(page, action)` in `public/app.js` with the same page + action as the route they call, so nobody sees a button that would be refused.
- **Employees page** (`#/employees`, `/api/admin/employees`): Owner manages everyone except themselves; Admins manage Employees only; an Employee with the `employees` page can manage other Employees but can only grant permissions they have and never Employee Management itself.
- **Owner vs actor**: `getOwnerPartyId()` = whose money (the owner). `actor` = who is clicking. Never mix them.

Security: HttpOnly SameSite=Strict session cookie (7 days, SHA-256 in DB, 2-minute in-memory cache); `x-csrf-token` + `idempotency-key` on every write; Origin check on non-GET; 5 failed logins → 15-minute IP lockout; CSP on all responses; binds to `127.0.0.1` unless `FINFAM_ALLOW_PUBLIC_HOST`.

---

## API Routes (`server.prisma.ts`)

All writes need `x-csrf-token` and an `idempotency-key` UUID. Permission per route: see `src/auth/permissions.ts`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/me` | Session check / setup + login detection (returns role, `allowedPages`, `allowedActions`, ownerPartyId, `businessConfigured`, `businessName`, `loanTypes`) |
| GET · PUT | `/api/settings` | Business settings: any signed-in user · Owner/Admin only (`owner_admin` in permissions.ts) `{businessName, loanTypes:{solo,joint,through}}` |
| POST | `/api/setup` · `/api/login` · `/api/auth/google` · `/api/logout` | Setup and sign-in/out |
| GET/POST · PATCH | `/api/admin/employees` · `/api/admin/employees/:id` | Team list/invite · role, permissions, revoke/restore |
| GET | `/api/through-partners` | Partners at least one Through loan goes through (by name) |
| GET/POST · GET/PATCH/DELETE | `/api/parties` · `/api/parties/:id` | Directory (with contacts) |
| GET | `/api/parties/:id/profile` | Borrower profile (loans, outstanding, Late cheque count and history) |
| GET | `/api/parties/:id/loans` | Loan rows, late installments and Late cheques history for the borrower/partner page |
| GET/POST · GET/PATCH/DELETE | `/api/accounts` · `/api/accounts/:id` | Loans |
| POST · POST/PATCH | `/api/accounts/:id/fund` · `/api/accounts/:id/status` | Funding date · status |
| POST | `/api/schedule/preview` | Preview installments |
| GET | `/api/accounts/:id/schedule.pdf` | Borrower schedule PDF (any loan with a schedule) |
| POST | `/api/installments/:id/date` · `/api/installments/:id/decision` | Move due date · External PASSED/CANCELLED/OPEN |
| POST | `/api/installments/:id/received-date` | Change the received date of a Passed installment, any loan type (`edit_finalized_records`) |
| POST | `/api/installments/:id/undo-passed` | Undo a Through Passed (reverses its payment; `edit_finalized_records`) |
| GET · GET | `/api/cheques?view=` · `/api/cheques/today.pdf` | Worklists · deposit PDF |
| GET · GET | `/api/cheques/expected?date=&to=&only=` · `/api/cheques/expected.pdf` | My collections (own cheques + Through installments) · PDF |
| GET | `/api/cheques/pending-through[.pdf]?partner=<id>` | Pending tab: past-due unpaid Through installments by party · PDF |
| POST | `/api/installments/:id/part-payments` | Save an installment's part payments (whole list) |
| POST | `/api/cheques/:id/result` · `/api/cheques/:id/reset` | Passed (`receivedDate` optional) · undo a Passed / Late (`edit_finalized_records`) |
| POST | `/api/cheques/:id/late` | Mark Late, `{newDate?}` moves it to a new cheque on that date |
| POST · POST | `/api/cheques/results` · `/api/accounts/:id/close` | Passed / Late (`newDate` optional) for several cheques · close a loan paid early |
| POST · POST | `/api/cheques/:id/redeposit` · `/api/cheques/:id/remove` | New date for a late cheque · remove a new date with nothing recorded |
| POST · POST | `/api/accounts/:id/receipts` · `/api/receipts/:id/reverse` | Payment · reversal |
| POST | `/api/accounts/:id/distributions` | Partner payout |
| GET/POST · GET · DELETE | `/api/accounts/:id/documents` · `…/documents/:docId/url` · `…/documents/:docId` | Documents |
| GET | `/api/dashboard/business` · `/business/analytics` · `/collections-forecast[/:date]` | Business dashboard |
| GET | `/api/dashboard/personal` · `/personal/analytics` · `/api/personal/statement.pdf` | Personal dashboard |
| GET | `/api/dashboard/personal/outstanding[.pdf]?only=&from=&to=` (PDF also `view=short`) | Outstanding amount (page · PDF) |
| GET · POST · POST | `/api/cash` · `/api/cash/opening` · `/api/cash/funds` | Cash |
| GET | `/api/audit?month=YYYY-MM` | Activity feed for one India-time month |

---

## Development

```bash
cd finance
npm install
npm run dev                 # http://127.0.0.1:3000
npm test                    # everything: unit, UI and database tests
npm run test:db             # just the database tests
npm run typecheck
npm run db:setup            # apply db/vouch-schema.sql, make vouch_app, write VOUCH_DATABASE_URL
```

**Env** (`.env`): `VOUCH_DATABASE_URL` (what the server connects as — the `vouch_app` role), `DATABASE_URL` (the owner, for `db:setup` and backups only), `GOOGLE_CLIENT_ID`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `FINFAM_DOCUMENTS_BUCKET`, `FINFAM_MAX_DOCUMENT_MB`, `FINFAM_SETUP_TOKEN`, `OWNER_EMAIL`, `FINFAM_BACKUP_*`, `HOST`, `PORT`, `FINFAM_ALLOW_PUBLIC_HOST`.

**UI tests** run `public/app.js` in a `node:vm` context with a fake DOM and fake `fetch`. The fake `/api/me` must include `role` (e.g. `'OWNER'`), or pages are hidden by permissions. The fake `/api/dashboard/collections-forecast` must return exactly 10 `days`. The fake DOM has no `dataset` on forms, so keep per-form state in closures.

**Database tests need no server.** They apply `db/vouch-schema.sql` to **PGlite** (in-memory Postgres) through the same type parsers and context code as production, as a non-bypassing `vouch_app` role, so the policies are real. Harness: `tests/helpers/test-db.ts` (`startTestDatabase`, `createTestBusiness`). `tests/lender-journey.test.ts` drives one lender’s whole working week through the real service layer — it is what proves the SQL, which type checking cannot.

**Stale**: the `test:postgres*` scripts and the ~24 older DB test files still expect the old Prisma schema and do not run.

**File names**: `server.prisma.ts`, `src/service.prisma.ts` and `src/cash.prisma.ts` keep their old names even though Prisma is gone — renaming `service.prisma.ts` would collide with the legacy `src/service.ts`.

**Sample data**: the current database holds 6 sample loans and a sample opening balance for design testing — **not real**. `node scripts/seed-design-cash.ts --replace-test-records` replaces them (keeps the login).

---

## Development Rules

1. **Preserve data.** Never drop tables or delete records without explicit confirmation.
2. **Money is integer paise** — `BigInt` in TS, `BIGINT` in DB, no floats. Rounding is half-up.
3. **Transactional writes** with `transaction(db, async () => {...})` (Serializable).
4. **Idempotency**: every POST/PATCH/DELETE route uses `idempotent()`.
5. **Audit every write**: `audit(actor, entity, id, action)`.
6. **Every new route goes in `src/auth/permissions.ts`**, or it is denied.
7. **Owner ≠ actor**: use `getOwnerPartyId()` for whose money, `actor` for who acted.
8. **Through partners**: any partner; arrangement derived via `throughArrangement()` (no money partners = `OWN_STAKE_EXTERNALLY_MANAGED`, else `MANAGED_POOL`); the partner it goes through is never a money partner on that loan. Never key behaviour on a party's name.
9. **Dashboard scope**: Business = SOLO + JOINT. Personal = the owner's share across all types.
10. **Contributions reconcile exactly** to `face` (FACE_SHARE) or `net` (NET_CASH) using `allocate()`.
11. **Installments sum exactly to `face_paise`.**
12. **Cheques are auto-created** for self-managed loans only; never create/delete them outside that flow. Through loans have no cheques.
13. **Mediator never reduces profit**; it comes out of the cash laid out.
14. **No WhatsApp automation**, no compulsory External cheque schedules.
15. **Frontend stays vanilla JS** in `public/app.js` + CSS files.
16. **Never add `business_id` filtering by hand** on a lender table — the policies do it, and a hand-written filter hides a missing one. Do filter `users`, `sessions`, `businesses` and `business_members` yourself: those are permissive.

---

## Important Files

| File | Role |
|---|---|
| `server.prisma.ts` | HTTP server and all API routes |
| `src/service.prisma.ts` | Main business logic |
| `src/cash.prisma.ts` | Cash ledger |
| `src/domain/money.ts` | Loan maths, mediator, `allocate`, `contributions` |
| `src/domain/accounts.ts` | `classifyAccount` |
| `src/domain/schedule.ts` | Schedule generation |
| `src/domain/document-processing.ts` | Image/PDF compression |
| `src/auth/permissions.ts` | Route → page/action map, permission groups |
| `src/auth/google.ts`, `src/auth/roles.ts` | Google token verify, role ranks |
| `src/owner-party.ts` | `getOwnerPartyId()` |
| `src/migrate-owner.ts` | `migrateOwnerAccount(email)` |
| `src/business-analytics.ts`, `src/personal-analytics.ts` | Dashboard analytics |
| `src/document-storage.ts` | Supabase Storage client |
| `src/pdf.ts`, `src/cheque-pdf.ts`, `src/schedule-pdf.ts` | PDFs |
| `src/database.ts` | DB helpers, and the per-request lender context |
| `db/vouch-schema.sql` | Authoritative schema, including the row-level-security policies |
| `scripts/db-setup.ts` | Applies the schema and makes the `vouch_app` role |
| `tests/helpers/test-db.ts` | PGlite harness for the database tests |
| `public/app.js`, `public/index.html` | Frontend (served at `/app`) |
| `public/home.html`, `public/home.css` | Public Vouch home page at `/` |
| `src/business-settings.ts`, `src/domain/business-settings.ts` | A lender’s settings read/write and `createBusiness` · validation |
| `docs/postgres-backup-and-migrations.md` | Backups and migration notes |
