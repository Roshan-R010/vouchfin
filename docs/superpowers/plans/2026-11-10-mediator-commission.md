# Mediator Commission Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an optional Mediator Commission (%) to Ayyappan Solo loans with correct disbursement/outlay/profit accounting, a compact conditional UI breakdown, and dashboard figures that reflect it automatically.

**Architecture:** One new pure function (`applyMediatorCommission`) produces a commission-adjusted `effectiveLoan` object with exactly the shape `calculateLoan` already returns. That object is fed into the *existing* `contributions()` call inside `createAccount`/`updateAccount` in place of the raw loan — so `accounts.interest_paise` becomes "net profit after commission" and `accounts.net_paise` becomes "actual cash outlay including commission" (both identical to today's values when commission is blank). Every downstream consumer (`postLoanCash`, `business-analytics.ts`, `personal-analytics.ts`) already reads these two columns and needs zero code changes. Two new columns (`commission_percent`, `commission_paise`) store the entered commission for display; borrower disbursement and effective interest are computed on the fly from already-stored values, never stored redundantly.

**Tech Stack:** Node.js 24 ESM + TypeScript, Prisma ORM (raw SQL via `src/prisma-db.ts`), PostgreSQL (Supabase), vanilla JS frontend, hash routing.

**Spec:** `docs/superpowers/specs/2026-11-10-mediator-commission-design.md`

## Global Constraints

- All amounts are integer paise (`BigInt`); never floating-point.
- Mediator commission is supported for `SOLO_SELF_MANAGED` loans only. Any nonzero commission submitted for a Joint or External loan is rejected server-side with `fail('Mediator commission is currently supported for Ayyappan Solo loans only.')`; the Add Loan form hides (not disables) the field for those types.
- `calculateLoan`, `contributions`, `allocate`, `postLoanCash`, `reverseCashSource`, `business-analytics.ts`, and `personal-analytics.ts` are **not modified** by this plan. The feature is implemented entirely by constructing a commission-adjusted `effectiveLoan` and feeding it into the existing `contributions()` call site — if a task's steps seem to require touching one of these files, stop and re-read spec §4 before proceeding.
- Going forward, `net_paise` (on `accounts` and `contributions`) means **actual cash outlay** (disbursement + commission); `interest_paise` means **net expected profit after commission**. Both are byte-identical to today's values whenever commission is blank/zero — this must hold for every existing no-commission test.
- `face_paise`, installment schedules, and cheque amounts are never touched by commission — the borrower's repayment obligation is always the full face value.
- Borrower-facing PDFs (`/api/accounts/:id/schedule.pdf`) already contain no commission/profit figures (verified in the spec) — no task in this plan should add any.
- Every multi-step financial write stays inside the existing `transaction()` / `reverseCashSource` + `postLoanCash` pattern `createAccount`/`updateAccount` already use — no new cash-movement code path is introduced.

## Review Focus

1. **Decimal commission rounding mismatch between the Add Loan preview and the saved loan** — e.g. entering "1.5%" must produce the exact same paise figures client-side and server-side (both use half-up rounding on the same formula). Task 4.
2. **Commission submitted for a Joint or External loan** — must be rejected server-side with a clear message even if the (hidden) field is somehow populated in the request body; never silently ignored or silently applied. Task 3.
3. **Editing a loan to add/change/remove commission** — must reverse the old cash movement and post exactly one new combined-outlay movement; never leaves both old and new movements active, never double-deducts. Task 3.
4. **Commission large enough to make net expected profit negative** — rejected server-side on both create and edit, not just discouraged in the UI. Task 1 and Task 3.
5. **Business Dashboard "Expected Profit" silently showing the pre-commission figure** — this design's correctness for dashboards depends on *not* touching `business-analytics.ts`; a wrong field name would silently break this. Task 3's test asserts the dashboard aggregate directly, not just the raw `accounts` row.

---

## Task 1: Domain Logic — `applyMediatorCommission`

**Files:**
- Modify: `src/domain/money.ts`
- Test: `tests/domain.test.ts`

**Interfaces:**
- Consumes: `calculateLoan` (already in this file, unchanged)
- Produces: `applyMediatorCommission(loan: ReturnType<typeof calculateLoan>, commissionNumerator: bigint, commissionDenominator: bigint, rounding: Rounding): { commission: bigint; effectiveLoan: ReturnType<typeof calculateLoan> }`

- [ ] **Step 1: Write failing tests**

  ```ts
  test('applyMediatorCommission matches the confirmed 10L/11%/1% example', () => {
    const loan = calculateLoan(100000000n, 11n, 1n, 'half-up');
    const result = applyMediatorCommission(loan, 1n, 1n, 'half-up');
    assert.equal(result.commission, 1000000n);
    assert.equal(result.effectiveLoan.interest, 9000000n);
    assert.equal(result.effectiveLoan.netCash, 91000000n);
    assert.equal(result.effectiveLoan.face, 100000000n);
  });

  test('applyMediatorCommission matches the confirmed 20L/15%/2% example', () => {
    const loan = calculateLoan(200000000n, 15n, 1n, 'half-up');
    const result = applyMediatorCommission(loan, 2n, 1n, 'half-up');
    assert.equal(result.commission, 4000000n);
    assert.equal(result.effectiveLoan.interest, 22000000n);
    assert.equal(result.effectiveLoan.netCash, 178000000n);
  });

  test('applyMediatorCommission with zero commission is identical to the base loan', () => {
    const loan = calculateLoan(100000000n, 10n, 1n, 'half-up');
    const result = applyMediatorCommission(loan, 0n, 1n, 'half-up');
    assert.deepEqual(result.effectiveLoan, loan);
    assert.equal(result.commission, 0n);
  });

  test('applyMediatorCommission handles a decimal commission percentage', () => {
    const loan = calculateLoan(100000000n, 10n, 1n, 'half-up');
    const result = applyMediatorCommission(loan, 15n, 10n, 'half-up'); // 1.5%
    assert.equal(result.commission, 1500000n);
  });

  test('applyMediatorCommission rejects commission that would make net profit negative', () => {
    const loan = calculateLoan(100000000n, 10n, 1n, 'half-up'); // interest = 10,000,000 paise
    assert.throws(() => applyMediatorCommission(loan, 6n, 1n, 'half-up'), /too high/);
  });
  ```

- [ ] **Step 2: Run tests to verify they fail**

  Run: `node --test tests/domain.test.ts`
  Expected: FAIL — `applyMediatorCommission is not a function` / not exported.

- [ ] **Step 3: Implement `applyMediatorCommission` in `src/domain/money.ts`**

  ```ts
  export function applyMediatorCommission(loan: ReturnType<typeof calculateLoan>, commissionNumerator: bigint, commissionDenominator: bigint, rounding: Rounding) {
    if (commissionNumerator < 0n || commissionDenominator <= 0n || commissionNumerator >= 100n * commissionDenominator) throw new Error('Invalid commission percentage');
    const commission = commissionNumerator > 0n ? calculateLoan(loan.face, commissionNumerator, commissionDenominator, rounding).interest : 0n;
    const netRetained = loan.interest - 2n * commission;
    if (netRetained < 0n) throw new Error('Mediator commission is too high — net expected profit would be negative.');
    return { commission, effectiveLoan: { face: loan.face, interest: netRetained, netCash: loan.face - netRetained, expectedGrossProfit: netRetained } };
  }
  ```

- [ ] **Step 4: Run tests to verify they pass**

  Run: `node --test tests/domain.test.ts`
  Expected: PASS, all 5 new tests plus the existing tests in this file unaffected.

- [ ] **Step 5: Typecheck**

  Run: `npm run typecheck`
  Expected: PASS.

- [ ] **Step 6: Commit**

  ```bash
  git add src/domain/money.ts tests/domain.test.ts
  git commit -m "feat: add applyMediatorCommission pure function"
  ```

---

## Task 2: Database Schema & Migration

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20261110_mediator_commission/migration.sql`

**Interfaces:**
- Produces: `accounts.commission_percent` (TEXT, nullable) and `accounts.commission_paise` (BIGINT, default 0) columns; Prisma client regenerated.

- [ ] **Step 1: Add the two fields to `model accounts` in `prisma/schema.prisma`**

  ```prisma
  commission_percent String?
  commission_paise   BigInt  @default(0)
  ```
  Place them directly after `rate_text` / near `interest_paise`, `net_paise` for readability — no relation changes needed.

- [ ] **Step 2: Create `prisma/migrations/20261110_mediator_commission/migration.sql`**

  ```sql
  ALTER TABLE "accounts" ADD COLUMN "commission_percent" TEXT;
  ALTER TABLE "accounts" ADD COLUMN "commission_paise" BIGINT NOT NULL DEFAULT 0;
  ```

- [ ] **Step 3: Apply and regenerate**

  Run: `npm run db:deploy && npm run db:generate`
  Expected: migration applies cleanly; existing rows get `commission_percent=NULL`, `commission_paise=0`.

- [ ] **Step 4: Typecheck**

  Run: `npm run typecheck`
  Expected: PASS (no code references the new columns yet).

- [ ] **Step 5: Commit**

  ```bash
  git add prisma/schema.prisma prisma/migrations/20261110_mediator_commission
  git commit -m "feat: add commission_percent and commission_paise to accounts"
  ```

---

## Task 3: Service Layer — `createAccount`, `updateAccount`, API Exposure

**Files:**
- Modify: `src/service.prisma.ts`
- Modify: `server.prisma.ts` (add the two columns to the `/api/accounts` list `SELECT`)
- Test: `tests/mediator-commission.test.ts` (new; add to `test:postgres:current` in `package.json`)

**Interfaces:**
- Consumes: `applyMediatorCommission` (Task 1), `commission_percent`/`commission_paise` columns (Task 2)
- Produces: `createAccount`/`updateAccount` accept `data.commissionPercent: string | undefined`; `accountView`'s returned `account` object and the `/api/accounts` list rows both include `commission_percent`, `commission_paise`.

- [ ] **Step 1: Write failing integration tests**

  Follow the fixture + `transaction(...)`/`ROLLBACK_CHECK` pattern already used in `tests/loan-documents.test.ts` and `tests/prisma-smoke.test.ts` (insert a `users` row, `parties` rows for owner+borrower with roles `OWNER,INVESTOR` / `BORROWER`, then `createAccount`).

  ```ts
  test('mediator commission: Solo loan creation produces the confirmed 10L/11%/1% figures', async () => {
    // ...fixture setup...
    const loan = await createAccount({type:'SOLO_SELF_MANAGED', arrangement:'NONE', borrowerId, face:'1000000', rate:'11', commissionPercent:'1', agreementDate:day, schedule:{mode:'COUNT',count:1,firstDate:day,intervalDays:7}, basis:'FACE_SHARE', partners:[]}, owner);
    const account = await one(db, 'SELECT * FROM accounts WHERE id=?', loan.id);
    assert.equal(account.commission_paise, 1000000);   // ₹10,000
    assert.equal(account.interest_paise, 9000000);     // ₹90,000 net profit
    assert.equal(account.net_paise, 91000000);          // ₹9,10,000 outlay
    assert.equal(account.face_paise, 100000000);         // unchanged obligation
    const contribution = await one(db, 'SELECT * FROM contributions WHERE account_id=?', loan.id);
    assert.equal(contribution.net_paise, 91000000);
    assert.equal(contribution.profit_paise, 9000000);
    const movements = await all(db, "SELECT managed_out_paise FROM cash_movements WHERE source_id=? AND kind='LOAN_OUT'", loan.id);
    assert.equal(movements.length, 1);
    assert.equal(movements[0].managed_out_paise, 91000000); // one combined movement, not two
    const installmentTotal = (await all(db, 'SELECT amount_paise FROM installments WHERE account_id=?', loan.id)).reduce((s:number,r:any)=>s+r.amount_paise,0);
    assert.equal(installmentTotal, 100000000); // borrower obligation still equals full face
  });

  test('mediator commission: blank commission is byte-identical to today\'s calculation', async () => {
    // create one loan with commissionPercent omitted and one with commissionPercent:'0'; both must
    // produce interest_paise/net_paise equal to calculateLoan(face,rate,...) with no commission involved.
  });

  test('mediator commission: nonzero commission is rejected for Joint loans', async () => {
    await assert.rejects(() => createAccount({type:'JOINT_SELF_MANAGED', arrangement:'NONE', borrowerId, face:'1000000', rate:'11', commissionPercent:'1', agreementDate:day, schedule:{...}, basis:'FACE_SHARE', partners:[{partyId:investor,amount:'500000'}]}, owner), /Solo loans only/);
  });

  test('mediator commission: commission too high is rejected with net profit negative', async () => {
    await assert.rejects(() => createAccount({..., rate:'10', commissionPercent:'6', ...}, owner), /too high/);
  });

  test('mediator commission: editing a loan to add commission reconciles cash without duplicate deduction', async () => {
    // create with commissionPercent omitted, then updateAccount(...,{commissionPercent:'1', rate:'11', ...})
    // assert exactly one ACTIVE (non-reversed) LOAN_OUT movement for the account, with managed_out_paise = 91000000,
    // and the original movement has a reversal recorded (reverseCashSource already does this — just assert the end state).
  });

  test('mediator commission: Business Dashboard Expected Profit reflects the commission-adjusted figure', async () => {
    // create the 10L/11%/1% loan, then call businessDashboard() or businessAnalytics('current', day) and assert
    // the delta in totals.profit (or metrics equivalent) for this loan is 9000000, not 11000000.
  });
  ```

- [ ] **Step 2: Add the test file to `package.json`'s `test:postgres:current` script**

- [ ] **Step 3: Run tests to verify they fail**

  Run: `npm run test:postgres:current` (requires `DATABASE_URL`)
  Expected: FAIL — `createAccount` doesn't recognize `commissionPercent` yet (today it's silently ignored as an unknown field, so the Joint-rejection and negative-profit tests fail because no rejection occurs, and the Solo test fails because `commission_paise`/adjusted `interest_paise`/`net_paise` don't exist/aren't adjusted).

- [ ] **Step 4: Implement in `src/service.prisma.ts`**

  In `createAccount` (around the existing `const loan=calculateLoan(...)` line): parse `data.commissionPercent` the same way `rate` is parsed (`str`, then `/^\d{1,2}(\.\d{1,4})?$/`, blank/undefined → `'0'`). If `type!=='SOLO_SELF_MANAGED'` and the parsed commission is nonzero, `fail('Mediator commission is currently supported for Ayyappan Solo loans only.')`. Otherwise call `applyMediatorCommission(loan, cNum, cDen, 'half-up')`, catching its thrown `Error` and re-raising via `fail(err.message)` (so it carries the existing 400-status convention the rest of this file uses via `fail()`, matching how other domain errors are surfaced here). Use `commissionResult.effectiveLoan` wherever `loan` is currently passed into `contributions(...)` and into the `accounts` INSERT's `interest_paise`/`net_paise` values (`num(loan.interest)` → `num(commissionResult.effectiveLoan.interest)`, same for `netCash`). Add `commission_percent` (the entered text or `null`) and `commission_paise` (`num(commissionResult.commission)`) to the same INSERT statement's column list and values.

  In `updateAccount`: add `isChangingCommission = data.commissionPercent!==undefined && data.commissionPercent!==(existing.commission_percent||'0')` to the existing `if(isChangingFace||isChangingRate||...)` trigger condition. Inside that block, apply the same `applyMediatorCommission` call (using the possibly-updated `rate`/`commissionPercent`) before calling `contributions(...)`, and add `commission_percent`/`commission_paise` to the `UPDATE accounts SET ...` statement.

  In `accountView`: add `commission_percent, commission_paise` to the account's `SELECT a.*, ...` — already covered by `a.*` if the `SELECT` uses a wildcard (verify; `accountView`'s query is `SELECT a.*, ...` so this is already automatic — confirm and skip if so).

- [ ] **Step 5: Add the two columns to the `/api/accounts` list query in `server.prisma.ts`**

  The existing `SELECT a.id,a.reference,a.type,a.arrangement,a.face_paise,a.interest_paise,a.net_paise,...` gains `a.commission_percent,a.commission_paise` in the same column list.

- [ ] **Step 6: Run tests to verify they pass**

  Run: `npm run test:postgres:current`
  Expected: PASS.

- [ ] **Step 7: Typecheck**

  Run: `npm run typecheck`
  Expected: PASS.

- [ ] **Step 8: Commit**

  ```bash
  git add src/service.prisma.ts server.prisma.ts tests/mediator-commission.test.ts package.json
  git commit -m "feat: add mediator commission support to createAccount/updateAccount"
  ```

---

## Task 4: Frontend — Add Loan Form

**Files:**
- Modify: `public/app.js`

**Interfaces:**
- Consumes: loan type selector (`f.accountType`), existing `preview()` function
- Produces: a `commissionPercent` form field; `preview()` extended to compute and display commission-adjusted figures

- [ ] **Step 1: Add the field to the Loan Details section**, next to the existing `rate` field (same `field(...)` helper pattern), wrapped so it's only shown for Solo:

  ```js
  ${field('commissionPercent','Mediator Commission (%, optional)','text','','inputmode="decimal"')}
  ```
  Give its wrapping `.field` an id/class (e.g. `id="commissionField"`) so visibility can be toggled by loan type in Step 3.

- [ ] **Step 2: Extend `preview()` to compute commission figures**, mirroring the existing inline half-up rounding pattern used for `interest`:

  ```js
  const commissionRaw = f.commissionPercent?.value.trim();
  let commission = 0n, netRetained = interest; // interest is already computed above in preview()
  if (commissionRaw && /^\d{1,2}(\.\d{1,4})?$/.test(commissionRaw)) {
    const [cw,cp=''] = commissionRaw.split('.'), cNum=BigInt(cw+cp), cDen=10n**BigInt(cp.length);
    commission = (face*cNum*2n+100n*cDen)/(200n*cDen); // same half-up formula as the existing `interest` line, applied to cNum/cDen
    netRetained = interest - 2n*commission;
  }
  const disbursement = face - (interest - commission);
  ```
  Update the existing `preview-interest`/`preview-net`/`preview-profit` targets to use `netRetained`/`(face-netRetained)`/`netRetained` respectively (identical to today's `interest`/`net`/`interest` when `commission` is `0n`). Add two new review rows, shown only when `commission>0n`: **Mediator Commission** (`fmt(commission)`) and **Borrower Disbursement** (`fmt(disbursement)`) — reuse the existing `.new-loan-review-row` markup pattern.

- [ ] **Step 3: Show/hide the commission field by loan type**

  Wherever the existing code already toggles Joint-only fields (partner rows) by `f.accountType.value`, add `commissionField.classList.toggle('hide', f.accountType.value!=='solo')` to the same type-change handler, and call it once on initial render so the field starts hidden/shown correctly for the default selected type.

- [ ] **Step 4: Typecheck is not applicable (plain JS)** — run a syntax check instead

  Run: `node --check public/app.js`
  Expected: `SYNTAX OK` style pass (no output / exit 0).

- [ ] **Step 5: Commit**

  ```bash
  git add public/app.js
  git commit -m "feat: add mediator commission field and preview to the Add Loan form"
  ```

---

## Task 5: Frontend — Loan Detail Page

**Files:**
- Modify: `public/app.js`
- Modify: `public/design.css`

**Interfaces:**
- Consumes: `a.commission_percent`, `a.commission_paise`, `a.face_paise`, `a.net_paise`, `a.interest_paise` (already present on the account object returned by `/api/accounts/:id`, per Task 3)

- [ ] **Step 1: Add a compact conditional breakdown block**, rendered only when `a.commission_percent` is truthy, placed directly after the existing `.loan-detail-terms` block in the hero:

  Compute the display values inline (no new backend fields needed):
  ```js
  const effectiveInterest = a.face_paise - (a.net_paise - a.commission_paise); // = raw interest - commission
  const disbursement = a.net_paise - a.commission_paise;
  const netProfitPercent = (a.interest_paise / a.face_paise * 100); // display only, round to 1 decimal
  ```
  Render as a small key:value strip (not a bordered KPI card) — e.g. a `.loan-detail-commission` div with rows for Entered Interest (`a.rate_text`%), Mediator Commission (`a.commission_percent`% · `fmt(a.commission_paise)`), Effective Borrower Interest, Borrower Disbursement, Net Expected Profit (`netProfitPercent`% · `fmt(a.interest_paise)`), matching the spec's exact line format.

- [ ] **Step 2: Add the same field to the Edit Loan form**, mirroring the existing `rate` field exactly:

  ```js
  ${field('commissionPercent','Mediator Commission (%, optional)','text',a.commission_percent||'','inputmode="decimal"')}
  ```
  placed next to the existing `rate` field in `editLoanSection`, shown only when `!external` and the loan type is Solo (same visibility rule as Task 4).

- [ ] **Step 3: Add minimal CSS** for `.loan-detail-commission` in `public/design.css` — small font, muted labels, compact row layout, matching the existing `.loan-detail-solo`/`.mini.muted` visual language already used for the single-contributor Investor Analytics display. No new color system — reuse existing tokens.

- [ ] **Step 4: Syntax check**

  Run: `node --check public/app.js`
  Expected: pass.

- [ ] **Step 5: Commit**

  ```bash
  git add public/app.js public/design.css
  git commit -m "feat: show mediator commission breakdown on the loan detail page"
  ```

---

## Task 6: Manual Verification Checklist

No new code — the explicit end-to-end checklist from the request, run against the real dev database with `npm run dev`, before calling the feature done. (No automated frontend test harness exists in this app beyond hand-rolled DOM mocks for specific existing tests — every dashboard/loan-detail feature so far has been verified this way, per the document-management plan's precedent.)

- [ ] Create a Solo loan with ₹10,00,000 / 11% / 1% commission; confirm the Add Loan preview shows Mediator Commission ₹10,000 and Borrower Disbursement ₹9,00,000 before saving, and that these exact figures match what the loan detail page shows after saving (catches any frontend/backend rounding drift — Review Focus #1).
- [ ] Create a Solo loan with a decimal commission (e.g. 1.5%) and confirm the preview's rounded figures match the saved loan's figures exactly.
- [ ] After saving, confirm the loan detail page's new breakdown shows all five lines exactly as in spec §9's example.
- [ ] Create a Solo loan with blank commission; confirm the loan detail page shows no breakdown block and looks byte-identical to a pre-feature loan.
- [ ] Attempt to select Joint or External loan type; confirm the Mediator Commission field is hidden.
- [ ] Confirm the Business Dashboard's Expected Profit KPI and monthly chart reflect the commission-adjusted figure for the commission loan.
- [ ] Confirm the Personal Finance dashboard's Amount Invested reflects the actual cash outlay (₹9,10,000) for Ayyappan's share of the commission loan.
- [ ] Edit the commission loan's interest rate (triggering the recompute path); confirm cash balances still reconcile (no duplicate deduction) via Cash Activity.
- [ ] Download the commission loan's repayment schedule PDF; confirm it shows only dates/amounts/total-to-repay, no commission or profit figures.
- [ ] Refresh the loan detail page; confirm the commission fields persisted correctly (not just in the just-created in-memory response).
- [ ] Re-run `npm test && npm run test:postgres:current`; confirm no regressions beyond the already-documented pre-existing unrelated failures.
