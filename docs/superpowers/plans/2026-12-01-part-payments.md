# Part Payments Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record an installment's money in pieces (S.No · Date · Amount) from a panel on the loan page, and show a progress bar for that installment instead of its Passed/Bounced buttons.

**Architecture:** Each part payment is an ordinary `receipts` row with `method='PART'` against the installment, so the balance, cash ledger and Activity work unchanged. A new cheque status `SET_ASIDE` takes the installment's cheque off every cheque worklist (they all filter `status='PENDING'`) while part payments exist. One endpoint saves the whole panel in one Serializable transaction.

**Tech Stack:** Node ≥24 ESM TypeScript (no build), Prisma 7 raw SQL helpers (`src/prisma-db.ts`), PostgreSQL, vanilla JS `public/app.js`, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-01-part-payments-design.md`

## Global Constraints

- Money is integer paise; amounts arrive as rupee strings and go through `money()` (`^\d{1,13}(\.\d{1,2})?$` — the frontend strips commas before sending).
- Writes: `transaction(db, …)` (Serializable), `idempotent()` on the route, `audit()` on every write.
- New route must be added to `src/auth/permissions.ts` (page `receipts`), or it is denied.
- Receipts are never updated or deleted: a changed/removed part payment is reversed (`reverseReceipt`) and, if changed, recorded again.
- Frontend stays vanilla JS in `public/app.js`; styles go in `public/design.css` next to `.loan-detail-result-actions`.
- Do not commit; the working tree already holds the user's uncommitted work. Leave commits to the user.
- Do not touch the deposit worklist, Yesterday's Cheques, bounce reminders or PDFs (spec non-goal).

## Review Focus

1. **Double-tap on Confirm** → one save only. Covered by `idempotent()` plus disabling the Confirm button while the request is in flight (Task 3 UI test asserts `disabled`).
2. **Part payment reversed from the Receipts list instead of the panel** → when the last one goes, the cheque must return to `PENDING`, not stay hidden as `SET_ASIDE`. Task 1 test `reversing the last part payment elsewhere restores the cheque`.
3. **Total over the installment** (₹12k + ₹10k on ₹20k) → rejected with "Part payments exceed the installment amount.", nothing saved, cheque unchanged. Task 1 test.
4. **Future date typed** → rejected with "A part payment cannot be dated in the future." Task 1 test.
5. **Undo Passed/Bounced attempted on a SET_ASIDE cheque** (stale tab / API) → `resetChequeResult` refuses with 409 "This installment has part payments. Change them from the installment." Task 1 test.

---

### Task 1: Server — SET_ASIDE status and `savePartPayments`

**Files:**
- Create: `prisma/migrations/20261201_cheque_set_aside/migration.sql`
- Modify: `src/service.prisma.ts` (`getAccount` installments query ~line 138, `reverseReceipt` ~398, `setInstallmentDate` ~527, `resetChequeResult` ~598; new functions after `reverseReceipt`)
- Test: `tests/part-payments.test.ts` (new; add to `test:postgres:current` in `package.json`)

**Interfaces:**
- Produces:
  - `type PartPaymentRow = { id?: string; receivedDate: string; amount: string }`
  - `savePartPayments(installmentId: string, rows: PartPaymentRow[], actor: string): Promise<{ installmentId: string; paid_paise: number; part_payments: { id: string; received_date: string; amount_paise: number }[] }>`
  - `syncPartMode(installmentId: string): Promise<void>` — sets the installment's cheque `PENDING→SET_ASIDE` when ≥1 active PART receipt exists, `SET_ASIDE→PENDING` when none. No-op without a cheque.
  - `getAccount(id)` installments each gain `part_payments: {id, received_date, amount_paise}[]` (active PART receipts: `method='PART' AND reversal_of IS NULL` and not reversed), ordered by `received_date, created_at`.

- [ ] **Step 1: Migration.** Drop and recreate `cheques_status_check` as `CHECK (status IN ('PENDING','PASSED','BOUNCED','SET_ASIDE'))`. Apply with `npm run db:deploy` against the test database only.

- [ ] **Step 2: Write the failing test** `tests/part-payments.test.ts`, same rollback pattern as `tests/cheque-reset.test.ts` (one `transaction`, throw `ROLLBACK_CHECK`, reuse existing owner party). Solo loan, face ₹1,00,000, 2 installments of ₹50,000 dated today. Assertions in order:
  - `savePartPayments(inst1, [{receivedDate: today, amount:'20000'}])` → `paid_paise === 2000000`, cheque status `'SET_ASIDE'`, one receipt with `method='PART'`, one `cash_movements` row of kind `COLLECTION` for it.
  - Second call with the first row's `id` unchanged plus `{amount:'10000'}` → still one original receipt not reversed, 2 part payments, `paid_paise === 3000000`.
  - Same call but first row amount `'15000'` → old receipt reversed (a `REVERSAL` row with `reversal_of` = old id), a new PART receipt of 1500000, `paid_paise === 2500000`.
  - Rows totalling ₹60,000 → rejects `/exceed the installment amount/`; `paid_paise` still 2500000.
  - Row dated tomorrow → rejects `/cannot be dated in the future/`.
  - `confirmChequeResult(cheque1, 'PASSED')` → rejects (status not PENDING).
  - `resetChequeResult(cheque1)` → rejects `/has part payments/`.
  - `setInstallmentDate(inst1, <tomorrow>)` → succeeds; cheque `scheduled_date` follows.
  - `savePartPayments(inst1, [])` → `paid_paise === 0`, cheque back to `'PENDING'`.
  - *reversing the last part payment elsewhere restores the cheque:* save one row, then `reverseReceipt(thatId, {reason:'x'})` → cheque `'PENDING'`.
  - Installment 2: `confirmChequeResult(cheque2,'BOUNCED')`, then `savePartPayments(inst2, [...])` → rejects `/undo the cheque result first/`.
  - Through loan installment marked `CANCELLED` via `setInstallmentDecision` → `savePartPayments` rejects `/cancelled/`.
  - Through loan open installment → save works, no cheque involved, `paid_paise` updated.

- [ ] **Step 3: Run it, expect FAIL** — `node --test tests/part-payments.test.ts` → fails on missing export `savePartPayments`.

- [ ] **Step 4: Implement** in `src/service.prisma.ts`:
  - `savePartPayments` inside `transaction(db, …)`. Load installment + account + cheque + decision. Refuse (via `fail`) in this order:
    - account not `ACTIVE` → "Part payments can only be recorded on an active loan."
    - `decision='CANCELLED'` → "This installment is cancelled."
    - cheque status `PASSED`/`BOUNCED` → "Undo the cheque result first." (409)
    - any active non-PART receipt on the installment → "This installment already has a payment recorded another way."
    - row `id` not one of this installment's active PART receipts → "Part payment not found."
    - each row: `date()` valid and `<= today()` (else the future-date message); `money(amount) > 0`
    - sum of rows > `installment.amount_paise` → "Part payments exceed the installment amount."
  - Then: rows whose `id` matches with identical date and paise are kept; every other existing active PART receipt is reversed via `reverseReceipt(id, {reason:'Part payment changed'}, actor)`; all remaining rows are recorded via `recordReceipt({amount, method:'PART', installmentId, receivedDate, reference:''}, accountId, actor)`. Reversals happen before inserts. Then `syncPartMode`, then `audit(actor,'installment',installmentId,'part_payments_saved',`${count} payments; ${total} paise`)`. Return the shape above.
  - `reverseReceipt`: after reversing, if the original was `method='PART'` and has an `installment_id`, call `syncPartMode`.
  - `resetChequeResult`: refuse `SET_ASIDE` with 409 and the Review Focus message before the PENDING check.
  - `setInstallmentDate`: treat `SET_ASIDE` like `PENDING`.
  - `getAccount`: attach `part_payments`.

- [ ] **Step 5: Run, expect PASS** — `node --test tests/part-payments.test.ts`, then `npm run typecheck` and `npm run test:postgres` (all green except the documented synthetic-owner issue, unchanged from before).

---

### Task 2: Route and permission

**Files:**
- Modify: `server.prisma.ts` (next to the `/api/installments/:id/decision` route, ~line 334)
- Modify: `src/auth/permissions.ts` (next to line 47)
- Test: `tests/auth-permissions.test.ts` (extend)

**Interfaces:**
- Consumes: `savePartPayments` from Task 1.
- Produces: `POST /api/installments/:id/part-payments`, body `{ rows: PartPaymentRow[] }`, 200 with `savePartPayments`' result.

- [ ] **Step 1: Failing test** in `tests/auth-permissions.test.ts`: an Employee with page `receipts` is allowed `POST /api/installments/<uuid>/part-payments`; an Employee without `receipts` is denied.
- [ ] **Step 2: Run, expect FAIL** (route unknown → denied for both).
- [ ] **Step 3: Implement** the permission entry `{methods:['POST'],pattern:/^\/api\/installments\/[a-f0-9-]+\/part-payments$/,page:'receipts'}` and the route, copying the decision route's shape: `readBody` → `idempotent(key, actor, …)` → `savePartPayments(id, Array.isArray(data.rows)?data.rows:[], actor)` → `invalidateCache()`.
- [ ] **Step 4: Run, expect PASS**, plus `npm run typecheck`.

---

### Task 3: Loan page — icon, ⋯ menu entry, panel, bar

**Files:**
- Modify: `public/app.js` (installment table ~line 904, ⋯ menu ~line 846, handlers ~lines 996-999)
- Modify: `public/design.css` (after line 1623; phone rules in the block at ~1792)
- Test: `tests/part-payments-ui.test.ts` (new; copy the vm/fake-DOM/fake-fetch harness from `tests/edit-loan-and-company-layout.test.ts`, `/api/me` includes `role:'OWNER'`; add to `npm test`)
- Modify: `CLAUDE.md` (add a "Part payments" paragraph under *Cheques, Reminders and Notifications*; add `SET_ASIDE` to the cheque lifecycle and the route to the API table)

**Interfaces:**
- Consumes: `installments[].part_payments`, `POST /api/installments/:id/part-payments`.
- Produces (inside the loan page closure):
  - `partMode(i) = i.part_payments?.length > 0`
  - `canPartPay(i) = a.status==='ACTIVE' && !partMode(i) && i.paid_paise===0 && i.decision!=='CANCELLED' && (!i.cheque_id || i.cheque_status==='PENDING')`
  - `iconRowId` = id of the first installment (by `sequence_no`) with `paid_paise < amount_paise && decision!=='CANCELLED'`, only if `canPartPay` holds for it; otherwise none.

Behaviour to build:
- **Normal rows unchanged**, except the `iconRowId` row gets `<button class="part-pay-icon" data-id aria-label="Record part payment for installment N">◔</button>` after its actions.
- **Part-mode rows:** the status pill and all action buttons are replaced by `<button class="part-bar part-bar--{partial|complete|overdue}" data-id>` with an inner `.part-bar-fill` (`style="width:X%"`, X = paid/amount×100 rounded down, 100 when complete) and the label `₹paid / ₹amount` or `Paid in parts` when complete. `overdue` = not complete and `due_date < localDate()`; otherwise `partial`. Colours: amber partial, green complete, red overdue (use existing pill colour variables).
- **⋯ menu:** `<button class="button secondary" id="partPaymentMenuBtn">Part payment…</button>`, shown when any installment is `canPartPay` or `partMode`. It opens the panel with an installment `<select>` at the top listing those installments (`#N · date · ₹amount`).
- **Panel** (`#partPaymentPanel`, one at a time, modal-style like the edit-loan section): heading `Installment #N · ₹amount`. Table of rows S.No (auto 1..n) · Date (`<input type="date">`, default `localDate()`) · Amount (`<input inputmode="decimal">`) · remove ✕. Below that: `+ Add row`, a running line `₹collected of ₹amount · ₹left left` (red text when over), and Cancel / Confirm. It opens pre-filled from `part_payments` (each row carries its receipt `id`) or with one empty row. Confirm strips commas, drops fully empty rows, disables itself, `post('/installments/'+id+'/part-payments',{rows})`, then re-routes to refresh the loan page. On error, re-enable and show the message with the page's existing error/banner helper. Read-only (no inputs, no Confirm) when the loan is not `ACTIVE`.

- [ ] **Step 1: Failing UI test.** Fake `/api/accounts/loan-1` with 3 installments, all `cheque_status:'PENDING'`, `part_payments:[]`, `paid_paise:0`, except #2 has `part_payments:[{id:'r1',received_date:'2026-11-20',amount_paise:1000000}]`, `paid_paise:1000000`, `amount_paise:2000000`, `cheque_status:'SET_ASIDE'`, and a due date in the past. Assert:
  - `#2` row contains `part-bar part-bar--overdue`, `width:50%`, `₹10,000 / ₹20,000`, and no `cheque-result-detail` buttons.
  - Exactly one `part-pay-icon` in the table, and it is on #3 (not #1, which is paid in this fixture: give #1 `paid_paise=amount_paise`, `cheque_status:'PASSED'`).
  - The ⋯ menu contains `Part payment…`.
  - Clicking the #2 bar opens `#partPaymentPanel` with one row valued `10000`; adding a row of `5,000` and confirming sends `POST /api/installments/inst-2/part-payments` with body `{"rows":[{"id":"r1","receivedDate":"2026-11-20","amount":"10000"},{"receivedDate":<today>,"amount":"5000"}]}`, and the Confirm button is `disabled` while the fake fetch is pending.
- [ ] **Step 2: Run, expect FAIL** — `node --test tests/part-payments-ui.test.ts`.
- [ ] **Step 3: Implement** the markup, handlers and CSS described above. Keep panel state in closures (the fake DOM has no form `dataset`).
- [ ] **Step 4: Run, expect PASS** — `npm test` (whole suite) and `npm run typecheck`.
- [ ] **Step 5: Manual check** with `npm run dev` on a sample loan: record ₹10k on a ₹20k installment → amber bar, cheque gone from Cheque Schedule; add ₹10k → green "Paid in parts"; remove both → buttons back, cheque back in the worklist. Check the phone width too.
