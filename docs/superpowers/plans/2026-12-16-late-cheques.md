# Late Cheques (replaces Bounced) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Bounced + bounce reminders + bell with one **Late** action: the cheque is marked Late (optionally with a new date, which becomes a follow-up cheque), every Late is kept as history on the borrower page, and the Cheque Schedule shows a Late cheque muted on its old date without counting it.

**Architecture:** Late reuses the existing "new date" chain. `markChequeLate` sets the current cheque to `LATE` (+ `late_marked_on`) and, when a date is given, inserts the follow-up cheque exactly like `addRedeposit` (`replaces_cheque_id`). Everything that followed BOUNCED now follows LATE. `bounce_reminders` / `notifications` tables stay in the database untouched but the app no longer reads or writes them. Small pure rules (date check, schedule totals, borrower outcome, labels) live in `src/domain/late-cheques.ts` so they are unit-tested without a database.

**Tech Stack:** Node ≥24 ESM TypeScript (no build), Prisma 7 raw SQL (`src/prisma-db.ts`), PostgreSQL, vanilla JS `public/app.js`, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-16-late-cheques-design.md`

## Global Constraints

- One self-contained code commit on today's code (it is cherry-picked into priyamfin.in): no renames of owner names, no unrelated cleanup.
- Money integer paise; writes in `transaction(db, …)`, `idempotent()` on routes, `audit()` on every write.
- New route `POST /api/cheques/:id/late` must be in `src/auth/permissions.ts` (`cheques` + `confirm_cheque_result`).
- Preserve data: migration only converts `BOUNCED → LATE` and adds a nullable column; reminder/notification rows are kept.
- Never run `test:postgres:current`, `db:deploy`, data-writing scripts, or anything against `DATABASE_URL`. DB tests only via `npm run test:postgres` when `TEST_DATABASE_URL` is set.
- Frontend stays vanilla JS; reuse the existing *Received on* / New date picker markup.

## Review Focus

1. **Late with a date** must create exactly one follow-up for the amount still open, dated strictly after the late cheque's own date; the late cheque becomes a locked reference (no Passed / part payments / date edit).
2. **Undo Late** with an empty follow-up removes it; with a follow-up that has a result/parts it refuses (409 "Undo those first").
3. **Older data**: a cheque that was Bounced then Passed (has a live bounce reminder) gets `late_marked_on` backfilled, so Undo Passed returns it to LATE and part-mode clearing returns it to LATE.
4. **Schedule totals**: LATE rows are listed (muted, "Late → 5 DEC" / "Late · no date yet") but never in day total, count or TOTAL; with Skip marked they are left out entirely.
5. **Removed surfaces**: no bell, no `/api/notifications*`, `/api/bounce-reminders*` (route and permission entry gone → unknown routes are denied).

---

## Task 1: Pure Late rules

**Files:** create `src/domain/late-cheques.ts`, `tests/late-cheques-domain.test.ts`; add the test to `npm test` in `package.json`.

Interface:
```ts
export function checkLateDate(chequeDate: string, newDate: string): void          // throws 400 "The new date must be after the late cheque date." unless newDate > chequeDate
export function countedCheques<T extends {status:string;amount_paise:number}>(rows: T[]): {count:number;amount:number} // LATE rows excluded
export function lateLabel(newDate: string|null|undefined, ascii?: boolean): string // "Late → 5 DEC" | "Late · no date yet" (ascii: "Late -> 5 DEC" | "Late - no date yet")
export function lateOutcome(r:{paid_paise:number;installment_amount:number;new_date:string|null}): 'PAID'|'PENDING'|'NO_DATE'
```
Tests (`node --test tests/late-cheques-domain.test.ts`):
- `checkLateDate refuses same or earlier date` — same day and day before throw `/must be after/`; day after passes.
- `countedCheques leaves Late rows out` — PENDING 100 + PASSED 50 + LATE 70 → `{count:2,amount:150}`.
- `lateLabel` — `'2026-12-05'` → `'Late → 5 DEC'`; `null` → `'Late · no date yet'`; ascii variants.
- `lateOutcome` — fully paid → PAID; new date, unpaid → PENDING; no date → NO_DATE.

## Task 2: Migration and schema

**Files:** `prisma/migrations/20261216_cheque_late/migration.sql`, `prisma/schema.prisma` (`late_marked_on String?` on `cheques`).

SQL: drop `cheques_status_check`; `ADD COLUMN late_marked_on TEXT`; backfill `late_marked_on` from a non-cancelled `bounce_reminders.bounce_date` (covers bounced-then-passed cheques); `UPDATE … SET status='LATE', late_marked_on=COALESCE(late_marked_on,result_confirmed_on,scheduled_date) WHERE status='BOUNCED'`; re-add check `('PENDING','PASSED','LATE','SET_ASIDE')`. Run `npm run db:generate` (generate only) and `npm run typecheck`.

## Task 3: Service — mark, undo, chain

**Files:** `src/service.prisma.ts`.

- `markChequeLate(id, actor, newDate?)`: Solo/Joint, Active loan, current cheque, status PENDING, installment not fully paid; not-yet-due allowed. One transaction: `status='LATE', late_marked_on=today(), result_confirmed_on=today()`; with `newDate` (`checkLateDate`) insert follow-up `{replaces_cheque_id, amount = installment − paid, PENDING}`; audit `cheque.late_marked` detail `"<old> -> <new>"` or `"<old> -> no date yet"`. Returns `{id,status:'LATE',newChequeId,newDate}`.
- `confirmChequeResult`: PASSED only (`'Choose Passed, or mark the cheque Late.'`); LATE status refused with "This cheque is late. Add a new date for it and mark that one instead." No reminder/notification writes.
- `confirmChequeResults(ids, status, actor, receivedDate?, newDate?)`: PASSED or LATE; LATE runs `markChequeLate` for each with the same `newDate` (all-or-nothing, checked before writing).
- `addRedeposit`: allowed on LATE (not BOUNCED), `checkLateDate`. `setInstallmentDate` on a follow-up uses the same strict rule; LATE current cheque refused.
- `resetChequeResult`: LATE → PENDING, clears `late_marked_on`, removes empty follow-up (audit `redeposit_removed` "Late undone"); PASSED with `late_marked_on` → back to LATE.
- `syncPartMode`, `savePartPayments`, `closeLoan`: BOUNCED → LATE; part-mode clearing returns to LATE when `late_marked_on` is set.
- `accountView`: `late_on` = `c.late_marked_on` (replaces `bounced_on`); earlier cheques carry `late_marked_on`.
- Delete `getBounceReminders`, `markBounceReminderSeen`, `getNotifications`, `markNotificationRead`.

## Task 4: Service — dashboards, lists, borrower

**Files:** `src/service.prisma.ts`, `src/loan-list.ts`, `server.prisma.ts` (parties list).

- `businessDashboard`: metric `late` = current LATE cheques (i.e. no follow-up); `followup` = LATE or older PENDING.
- `chequeList`: every row gets `late_new_date` (follow-up's date); `today` view also returns LATE rows in range; `followup` uses LATE; `count`/`amount` via `countedCheques`.
- `borrowerProfile` → `overview.lateChequeCount`, `lateCheques` list; `partyLoans` → `lateCheques` rows `{account_id,reference,cheque_date,late_marked_on,new_date,outcome}`; late installments flag `late_cheque`.
- `/api/parties` list column `late_cheque_count` (cheques with `late_marked_on`).

## Task 5: Routes, permissions, PDF, Activity

**Files:** `server.prisma.ts`, `src/auth/permissions.ts`, `src/cheque-pdf.ts`, `src/activity.ts`, `src/domain/activity.ts`.

- `POST /api/cheques/:id/late {newDate?}` → `markChequeLate`; `/api/cheques/results` passes `newDate`; remove bounce-reminder and notification routes, their permission entries and the `notifications` page key; label "Confirm Passed / Late".
- `today.pdf?pending=1` drops LATE rows.
- `chequeDepositPdf`: LATE rows muted with `lateLabel(…, true)`, no S.No, amount in muted grey, excluded from day count/total; title count and TOTAL come from `countedCheques`.
- Activity: `cheque.late_marked` and old `cheque.bounced_confirmed` → "Cheque late"; `redeposit_added` → "Late cheque given a new date"; drop the `bounce_reminders` join.

Tests: `tests/dashboard-navigation.test.ts` adds `cheque PDF lists Late cheques without counting them` (row LATE 70 + PENDING 100 → `(Late -> 5 DEC)` present, `Total no of cheques: 1`, TOTAL `1,00,000.00`-style amount only); `tests/activity.test.ts` expects "Cheque late"; `tests/auth-permissions.test.ts` expects `/api/cheques/x/late` gated and `/api/notifications` unknown.

## Task 6: Frontend

**Files:** `public/app.js`, `public/design.css`, `public/today.css`, `public/yesterday.css`, `public/styles.css`.

- Remove bell button, `loadNotifCount`, `openReminderModal`, Business "Bounce Reminders" button and `/bounce-reminders` fetch; operation card "Late and unresolved" with note "N late (no new date) · M older pending".
- Loan page: **Late** button beside ✓ Paid / Passed on any PENDING unpaid current cheque (future too) with an inline `late-form` (optional date, `min` = day after cheque date) posting `/cheques/:id/late`; LATE row pill "Late · marked 1 DEC" + ＋ New date; reference rows "Late"; "Late earlier" tag; Undo list "Undo Passed / Late".
- Bulk bar: **Late** button + optional `#bulkLateDate`.
- Yesterday's / older / follow-up lists: **Late** button with the same inline optional date; status label "Late".
- Cheque Schedule page: LATE rows muted (`today-late-row`) with the label, not counted.
- Directory: "Late Cheques" column; borrower page: "Late cheques" metric + list (Loan · Cheque date · Marked late · New date · Outcome).

Tests: replace `tests/bounce-reminder-ui.test.ts` with `tests/late-cheques-ui.test.ts` — `no bell and no reminders button`, `directory shows Late Cheques column`, `borrower page lists late cheques`; update `tests/part-payments-ui.test.ts` (Late row: New date only; reference row "Late"; Undo Late; Late button on future cheque), `tests/dashboard-navigation.test.ts` (Yesterday Late button, schedule late row), `tests/activity-party-ui.test.ts` (`late_cheque`).

## Task 7: DB tests, docs, verify

- Rewrite `tests/bounce-reminders.test.ts` → `tests/late-cheques.test.ts` (mark with/without date, not-yet-due, New date later, Late again on follow-up, Undo Late, bulk Late, schedule rows + totals, borrower history, older bounced-then-passed undo → LATE); update `cheque-reset`, `bulk-results-and-close`, `part-payments`, `server-rules`, `borrower-profile`, `auto-complete`, `outstanding-db`, `prisma-smoke`, `admin-employees`, `auth-permissions`, `cash-ledger` for LATE; swap the file in `test:postgres:current`.
- `scripts/seed-design-cash.ts`: mark its sample cheque Late (`markChequeLate`) instead of Bounced (edit only, never run).
- CLAUDE.md: Bounced / reminders / notifications sections and routes describe Late.
- Run `npm run typecheck`, `npm test`; `npm run test:postgres` only if `TEST_DATABASE_URL` is set.
