# Mediator Commission Support — Design Spec

**Date:** 2026-11-10
**Author:** Ayyappan Finance

> **SUPERSEDED 2026-11-17.** Mediator rule is now: Interest Amount = Loan x Interest% (all profit). Total You Pay = Loan - Interest Amount. Mediator Amount = Loan x Mediator%, paid out of Total You Pay. Amount Given = Total You Pay - Mediator Amount. Nothing is subtracted twice. Applies to Solo, Joint and External loans. Sections 2-5 below describe the old rule.

---

## 1. Purpose

Some Ayyappan Solo loans are arranged through a mediator who takes a cut of the interest as a commission, paid in cash alongside the borrower's disbursement. Today the app has no way to record this: the full entered interest is treated as Ayyappan's profit, and the full face-minus-interest amount is treated as both "what the borrower received" and "what left Ayyappan's cash" — two things that are no longer the same number once a mediator is paid.

This spec adds an optional **Mediator Commission (%)** to loan creation, correctly splits cash out into borrower disbursement + mediator payment, and correctly reduces Ayyappan's expected profit by twice the commission (he loses the commission once in cash, and loses it a second time because that commission amount is no longer collectible interest).

## 2. Scope

**In scope:**
- Optional commission field on **Ayyappan Solo** loans only, at creation and edit.
- Correct disbursement / commission / actual-outlay / net-profit math, reusing the existing upfront-interest cash mechanism (no second bookkeeping pathway).
- A compact, conditional "Interest & Commission" breakdown on the loan detail page and in the Add Loan preview.
- Schema fields for the entered commission and its derived paise amount.

**Explicitly out of scope / blocked (per the request's own instruction not to assume these rules):**
- Commission on **Joint** loans — unconfirmed whether the mediator's cut is paid entirely by Ayyappan or shared proportionally among contributors. The form hides the commission field for Joint loans; the backend rejects a nonzero commission for any non-Solo loan with a clear error.
- Commission on **External** loans — same reasoning; also blocked.
- Mediator identity/name tracking, a mediator directory, or any commission-collection workflow.
- Any change to installment schedules, cheque amounts, or the borrower's repayment obligation (`face_paise` is untouched everywhere).

## 3. Confirmed Formulas

Given `F` = face value, `I` = entered interest %, `C` = entered commission % (blank/0 = none):

| Quantity | Formula | ₹10L, I=11%, C=1% |
|---|---|---|
| Raw interest (upfront, as today) | `F × I / 100` | ₹1,10,000 |
| Mediator commission | `F × C / 100` | ₹10,000 |
| Effective borrower interest | raw interest − commission | ₹1,00,000 |
| Borrower disbursement | `F` − effective borrower interest | ₹9,00,000 |
| Total actual cash outlay | disbursement + commission | ₹9,10,000 |
| Net expected profit | raw interest − 2×commission | ₹90,000 |
| Net retained profit % | `I − 2C` | 9% |

Verified against both confirmed worked examples in the request (₹10L/11%/1% → ₹9,10,000 outlay, ₹90,000 profit; ₹20L/15%/2% → ₹17,80,000 outlay, ₹2,20,000 profit) and the no-commission case (C=0 reduces every formula above to today's exact existing behavior, since subtracting zero changes nothing).

## 4. The Key Design Decision: Reinterpreting `interest_paise` / `net_paise`

The existing architecture stores two numbers on `accounts` (and mirrors them per-contributor in `contributions`): `interest_paise` (today: raw interest = Ayyappan's expected profit) and `net_paise` (today: face − interest = both "what the borrower received" **and** "what cash left Ayyappan's custody" — the same number, because without a third party those two things are identical).

A mediator breaks that identity: disbursement (₹9,00,000) and actual cash outlay (₹9,10,000) are now different numbers. Three systems already read these two columns directly, with no recalculation from `rate_text`:

- `src/cash.prisma.ts`'s `postLoanCash` deducts `contributions.net_paise` from Ayyappan's managed cash — this **is** the single existing disbursement-accounting mechanism the request says to reuse.
- `src/business-analytics.ts`'s `summarizeBusiness` sums `accounts.interest_paise` directly for the Business Dashboard's "Expected Profit" KPI, the monthly profit chart, and the profit-forecast-by-month allocation.
- `src/personal-analytics.ts` sums `contributions.net_paise` directly for "Amount Invested" per period.

Given that, the only way to make cash reconciliation and dashboard profit correct **without building a second, parallel bookkeeping pathway** (which the request explicitly forbids) is to let these two columns carry their new, correct meanings directly:

- **`net_paise` becomes the actual cash outlay** (disbursement + commission). For C=0 this is unchanged (outlay = disbursement, exactly as today).
- **`interest_paise` becomes the net expected profit after commission** (`I − 2C` in percentage terms). For C=0 this is unchanged (= raw interest, exactly as today).

This is achieved with **zero changes** to `calculateLoan`, `contributions`, `allocate`, `postLoanCash`, `business-analytics.ts`, or `personal-analytics.ts`. The only new code is one small pure function (§5) that produces an `effectiveLoan` object — `{face, interest: netRetainedProfit, netCash: face − netRetainedProfit, expectedGrossProfit: netRetainedProfit}` — with exactly the shape `calculateLoan` already returns, which gets fed into the *existing* `contributions()` call in place of the raw `calculateLoan` result. Every downstream consumer keeps reading the same two columns it already reads; they just now hold the commission-adjusted truth.

**Borrower disbursement** (₹9,00,000) and **effective borrower interest** (₹1,00,000) are not given their own stored columns — they're pure arithmetic on already-stored values (`net_paise − commission_paise` and `face_paise − that`, respectively) and are computed only where displayed (loan detail breakdown, Add Loan preview). This avoids storing a third redundant calculated value, per the request's instruction.

**Borrower repayment obligation** (`face_paise`, `installments`, `cheques`) is never touched by any of this — those stay exactly as calculated today, from `F`, independent of commission.

## 5. Domain Logic

One new pure function, `src/domain/money.ts`:

```ts
export function applyMediatorCommission(loan: ReturnType<typeof calculateLoan>, commissionNumerator: bigint, commissionDenominator: bigint, rounding: Rounding) {
  if (commissionNumerator < 0n || commissionDenominator <= 0n || commissionNumerator >= 100n * commissionDenominator) throw new Error('Invalid commission percentage');
  const commission = commissionNumerator > 0n ? calculateLoan(loan.face, commissionNumerator, commissionDenominator, rounding).interest : 0n;
  const netRetained = loan.interest - 2n * commission;
  if (netRetained < 0n) throw new Error('Mediator commission is too high — net expected profit would be negative.');
  return { commission, effectiveLoan: { face: loan.face, interest: netRetained, netCash: loan.face - netRetained, expectedGrossProfit: netRetained } };
}
```

It reuses `calculateLoan`'s own rounding (calling it a second time, on the commission rate, against the same face value) rather than duplicating the rounding formula — one rounding implementation, used twice. For `commissionNumerator = 0n`, `netRetained = loan.interest − 0 = loan.interest`, so `effectiveLoan` is structurally identical to `loan` — the no-commission case is not a special branch, it falls out of the same arithmetic, which is what makes "all existing no-commission calculations remain unchanged" a provable property rather than a hope.

`netRetained < 0` is the only validation this function needs: it's equivalent to `I ≥ 2C`, which already implies `I ≥ C` (effective interest ≥ 0, since C ≥ 0) and therefore implies disbursement ≤ face_paise is automatically satisfied too — no separate "negative disbursement" check is reachable once this one holds.

## 6. Database Changes

Two new nullable/defaulted columns on `accounts`, following the existing `rate_text` (entered, text) / `interest_paise` (derived, stored) pairing convention:

```prisma
model accounts {
  ...
  commission_percent String?            // entered C as text, e.g. "1", "1.5"; null = no commission
  commission_paise   BigInt  @default(0) // derived F×C/100, stored like interest_paise/net_paise
  ...
}
```

```sql
ALTER TABLE "accounts" ADD COLUMN "commission_percent" TEXT;
ALTER TABLE "accounts" ADD COLUMN "commission_paise" BIGINT NOT NULL DEFAULT 0;
```

Existing rows get `commission_percent = NULL`, `commission_paise = 0` — their `interest_paise`/`net_paise` values were already computed under the C=0 formula (since the feature didn't exist), so nothing about them needs recalculating; the migration adds columns only, touches no existing row's financial values.

## 7. Backend Validation & Flow (`createAccount`, `updateAccount`)

1. Parse `data.commissionPercent` the same way `rate` is parsed today (`/^\d{1,2}(\.\d{1,4})?$/`); blank/undefined → `0`.
2. If `type !== 'SOLO_SELF_MANAGED'` and the parsed commission is nonzero → `fail('Mediator commission is currently supported for Ayyappan Solo loans only.')`. Blank/zero commission on Joint/External passes through untouched (identical to today).
3. Call `calculateLoan(face, rateNum, rateDen, 'half-up')` exactly as today, then `applyMediatorCommission(loan, cNum, cDen, 'half-up')`. A thrown error becomes a 400 via the existing `fail()` convention.
4. Use `effectiveLoan` (not the raw `loan`) everywhere the raw `loan` is used today: the `contributions()` call and the `accounts` INSERT/UPDATE's `interest_paise`/`net_paise` values.
5. Store `commission_percent` (the entered text, or `null`) and `commission_paise` alongside.
6. `updateAccount` gains an `isChangingCommission` check (`data.commissionPercent !== undefined && data.commissionPercent !== (existing.commission_percent||'')`) added to the existing `isChangingFace || isChangingRate || ...` trigger for the full reverse-cash-and-recompute path — reusing that path unchanged (it already calls `reverseCashSource` then `postLoanCash` on any financial-terms change, which is exactly what a commission change is).

No changes to `postLoanCash`, `reverseCashSource`, or any cash-ledger code — the existing mechanism, fed the new `net_paise`, already does the right thing.

## 8. API Surface

`accountView` and the `/api/accounts` list query add `commission_percent, commission_paise` to their existing `SELECT` lists (two columns, no new endpoint). The frontend computes the two pure-display values (effective interest, disbursement) itself from fields already present (`face_paise`, `net_paise`, `commission_paise`) rather than the backend pre-computing and shipping yet more redundant fields.

## 9. Frontend

**Add Loan form:** one new optional field, "Mediator Commission (%, optional)", placed next to Interest (%); visible only when Loan Type = Ayyappan Solo (hidden — not disabled — for Joint/External, which is how "clearly communicate unsupported" is satisfied without a dead/greyed-out field). The existing client-side `preview()` function (which already duplicates the backend's half-up rounding for the interest amount) gains the same commission math, and the Loan Summary panel gains two rows shown only when commission is entered: **Mediator Commission** and **Borrower Disbursement**. The existing **Interest Amount** / **Amount Given** rows keep their existing IDs and update to the new (commission-adjusted) meaning automatically — identical values when commission is blank.

**Loan detail page:** a compact, conditional block (not a new large card section) shown only when `commission_percent` is set, placed directly under the existing loan terms header strip:

```
Entered Interest: 11%
Mediator Commission: 1% · ₹10,000
Effective Borrower Interest: 10% · ₹1,00,000
Borrower Disbursement: ₹9,00,000
Net Expected Profit: 9% · ₹90,000
```

For loans without commission, nothing new renders — the page is byte-for-byte what it is today. The existing "Edit loan" form gains the same optional field, mirroring the existing `rate` field's pattern exactly.

**Borrower-facing PDF** (`/api/accounts/:id/schedule.pdf`): inspected — it already only emits reference, borrower name, agreement date, total-to-repay (`face_paise`, untouched by commission), and per-installment date/amount lines. No commission or profit figure is present today and none is added; no code change needed here.

## 10. Dashboard Integration

Because `interest_paise`/`net_paise` carry the corrected meaning at the source, `business-analytics.ts` (Business Dashboard's Expected Profit KPI, monthly chart, profit forecast) and `personal-analytics.ts` (Amount Invested, forecast) require **no code changes** — they already read these two columns. This is the part of the design most worth distrusting on faith, so the test plan (§12) includes an explicit end-to-end check: create a commission loan, confirm the Business Dashboard's Expected Profit total reflects the commission-adjusted figure, not the raw interest.

The Upcoming Collections chart, cheque workflows, and borrower-outstanding calculations are all driven by `installments`/`cheques` (face-value based, untouched by commission) — unaffected by construction, not just by inspection.

## 11. Testing Strategy

- `applyMediatorCommission` is pure — direct unit tests in the no-DB suite: the two confirmed worked examples from the request, the no-commission (C=0) identity property, a decimal commission (e.g. 1.5%) rounding check, and the negative-net-profit rejection.
- `createAccount`/`updateAccount` commission handling — integration tests in the Postgres suite: the ₹10L/11%/1% scenario end-to-end (loan row, contribution row, and the resulting `cash_movements`/`cash_allocations` all carry the ₹9,10,000 outlay in one `LOAN_OUT` movement, not two), a Joint-loan commission rejection, an edit that adds commission to a previously no-commission loan and confirms cash reconciles after reversal+repost, and the Business Dashboard "Expected Profit" aggregate reflecting ₹90,000 for that loan.
