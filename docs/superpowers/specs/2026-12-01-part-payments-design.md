# Part payments per installment — design

Status: approved in conversation, 2026-12-01.

## Intent
Borrowers sometimes pay an installment in pieces (₹10k now, ₹10k later instead of ₹20k).
The owner wants to record those pieces against the one installment and see at a glance how much of it is in.

## Behaviour
- **Entry point (decided to avoid clutter):**
  - A small part-payment icon (◔) on **one row only**: the earliest installment that is not fully paid and not Cancelled,
    and only if that row is not already in part mode.
  - Loan page ⋯ menu → **Part payment…** → pick any open installment → same panel.
- **Panel:** rows of S.No · Date · Amount. Add / edit / remove rows, then Confirm. Cancel changes nothing.
  Total may not exceed the installment amount.
- **Part mode:** an installment with at least one confirmed part payment.
  - Its Passed/Bounced (Solo/Joint) or Passed/Cancelled (Through) buttons and the icon are replaced by a horizontal
    progress bar `₹collected / ₹due`. Tapping the bar opens the panel.
  - Colours: amber part-paid, green complete ("Paid in parts"), red if past due and still short.
  - Removing every part payment leaves part mode: buttons come back.
- All other installments behave exactly as today.

## Approaches
1. **Chosen:** part payments are ordinary `receipts` (method `PART`) against the installment; the installment's cheque
   moves to a new status `SET_ASIDE` while part payments exist. Cheque worklists/forecast filter on `PENDING`, so the
   cheque disappears from them without touching those screens.
2. Separate part-payment table — rejected: outstanding balance, cash ledger, Activity and dashboards would all need to learn it.
3. Derive part mode on the fly, no cheque status — rejected: every cheque query needs an extra check; easy to miss one.

## Rules
- One save endpoint takes the full list for an installment and applies it in one Serializable transaction:
  unchanged rows kept; removed/changed rows reversed (existing reversal + cash reversal); new rows recorded as receipts
  (with `postReceiptCash`). Receipts stay immutable.
- First part payment: cheque `PENDING → SET_ASIDE`. Last one removed: `SET_ASIDE → PENDING`.
  Not allowed if the cheque already has a Passed/Bounced result (undo it first) or if the installment was paid/cancelled normally.
- Through loans: same, no cheque involved. A Cancelled installment can't take part payments.
- Idempotent, audited, new route in `src/auth/permissions.ts` (page `receipts`).
- Money in integer paise.

## Non-goals
No change to the deposit worklist, Yesterday's Cheques, bounce reminders or PDFs beyond the cheque dropping out via its status.

## Left to the builder
Exact icon glyph, panel styling, endpoint path, test layout.
