# Late cheques (replaces Bounced) — design

Date: 2026-12-16 · Status: awaiting approval

## Why

Bounced + bounce reminders + bell items is more process than the lender needs. What matters is: the
cheque did not come in on its date, when it is coming instead, and a record of that against the
borrower, so the borrower page shows how reliable they are before lending again.

This change must be **one self-contained commit on top of today's code** (before any Vouch renames),
so it can be cherry-picked into the original app (priyamfin.in) as well.

## Goals

- A **Late** button wherever Bounced is today: loan page, Yesterday's Cheques, the multi-select bar.
- Late asks for a **new date, optional**. With a date, the cheque moves to that date. Without one,
  it shows "Late · no date yet" until a date is added.
- Every Late is **recorded** and shown on the borrower page (count + list).
- Cheque Schedule PDF and page: the cheque shows on its **new date**; on the **old date** it still
  shows, marked "Late → moved to DD MON" (or "Late · no date yet"), and is **not counted** in that
  day's total.

## Non-goals

- No reminders, no bell, no notifications. (Old reminder data is kept in the database, just unused.)
- No new rules about what happens to a borrower with many Late cheques. It is shown, not acted on.
- No change to Through loans (they have no cheques).

## Approaches considered

1. **Rename Bounced to Late and reuse the "new date" mechanism (chosen).** Today a bounced cheque
   is a locked reference and "＋ New date" adds a follow-up cheque that replaces it
   (`replaces_cheque_id`). Late is the same thing: the late cheque becomes the locked reference and
   the new date is the follow-up cheque, created in the same step. Part payments, Passed, worklists,
   forecast and My collections already work on the follow-up cheque.
2. Keep one cheque and just move its date, storing the original date in a new column. Simpler data,
   but a cheque that is late twice loses its history, and the whole redeposit flow would have to be
   rewritten. Rejected.
3. Keep Bounced and add Late beside it. Two buttons for nearly the same thing; not what was asked.

## The design

### Data

- Migration `20261216_cheque_late`:
  - `UPDATE cheques SET status='LATE' WHERE status='BOUNCED'`.
  - Add `cheques.late_marked_on TEXT NULL` (the day Late was pressed). Backfill from
    `result_confirmed_on` (else `scheduled_date`) for converted rows.
  - `bounce_reminders` and `notifications` tables are left untouched (data preserved, no longer
    written or read by the app).
- Cheque statuses become: PENDING → PASSED / LATE, or SET_ASIDE (part payments). LATE takes the
  place of BOUNCED everywhere in code (`service.prisma.ts`, `loan-list.ts`, `activity.ts`,
  dashboards, PDFs).

### Marking Late — `markChequeLate(actor, chequeId, newDate?)`

- Route: `POST /api/cheques/:id/late` `{newDate?}` (permission: `cheques` + `confirm_cheque_result`).
  Replaces the BOUNCED branch of `POST /api/cheques/:id/result` (which now accepts only PASSED).
- Allowed on the current cheque of an unpaid installment on an Active loan, when it is PENDING.
  Unlike Bounced, a cheque **not yet due can be marked Late** (the borrower may say in advance).
- In one transaction: cheque → `LATE`, `late_marked_on` = today; if `newDate` given, insert the
  follow-up cheque exactly as `addRedeposit` does (amount still open, `replaces_cheque_id`).
  `newDate` must be after the late cheque's own date.
- A Late cheque with no date yet shows **＋ New date** (existing `addRedeposit`, now allowed for
  LATE instead of BOUNCED). A follow-up cheque can itself be marked Late again.
- Bulk: `POST /api/cheques/results` keeps `{chequeIds,status}` with status PASSED or LATE; LATE in
  bulk takes an optional single `newDate` applied to all.
- Audit: `cheque.late_marked` (detail: old date → new date or "no date yet"). Activity page label
  "Cheque late". Old `bounced_confirmed` events display as "Cheque late" too.

### Undo

- ⋯ menu "Undo Late" (same rule as today's Undo Bounced: Owner/Admin or `edit_finalized_records`).
  Puts the cheque back to PENDING, clears `late_marked_on`, and removes the follow-up date if it has
  nothing recorded; otherwise the follow-up's result/parts must be undone first (same as today).
- Undo Passed on a cheque that was passed straight after a Late in older data returns it to LATE
  (replaces the "Bounced earlier" lookup through `bounce_reminders` with `late_marked_on`).

### Removed

- Bounce reminder routes, Seen, the Bounce Reminders button on the Business dashboard, the bell
  icon and its panel, `/api/notifications*`, `/api/bounce-reminders*` and their permission entries.
  Their tests are deleted or rewritten for Late.

### Where Late shows

- **Loan page:** the late cheque row reads "Late · marked DD MON" with the follow-up ↳ row under it
  (as today's bounced/new-date rows), or "Late · no date yet" with ＋ New date.
- **Yesterday's Cheques:** buttons **✓ Passed** and **Late**; Late opens an inline optional date.
- **Business dashboard:** the "Bounced" metric becomes "Late (no new date)"; follow-up counts use
  LATE cheques without a follow-up.
- **Borrower page:** "Late cheques: N" in the overview (all Late cheques, history kept even when a
  new date was later paid), and a list: loan · cheque date · marked late on · new date · outcome
  (Paid / Pending / No date yet).
- **Cheque Schedule** (page and PDF, `chequeList('schedule')` / `cheque-pdf.ts`): a LATE cheque in
  range shows on its own date, muted, with "Late → DD MON" or "Late · no date yet", excluded from the
  day total, count and TOTAL. Its follow-up shows normally on the new date. With **Skip marked
  cheques**, Late rows are skipped like any marked cheque.
- My collections, collections forecast, Pending worklists: already follow the current cheque, so
  they show the new date only.

## Testing

Unit/UI tests (`npm test`) updated for the new button and labels; DB tests (isolated test DB only,
`npm run test:postgres`) for: mark Late with/without date, not-yet-due Late, New date later, Late
again on the follow-up, Undo Late, bulk Late, schedule PDF marks + totals, borrower Late history,
migration of existing BOUNCED rows.

## Left to the builder

Exact wording of small labels, CSS for the muted Late row, and how the inline date picker looks
(reuse the existing *Received on* / New date pickers).
