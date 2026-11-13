# Borrower Profile System & Multiple Contact Numbers — Design Spec

**Date:** 2026-11-10
**Author:** Ayyappan Finance

---

## 1. Purpose

Today a borrower's information is scattered: one phone number on the `parties` record, loans findable only by filtering the Loans list, documents visible only on each individual loan page, and bounce history visible only via the dashboard's bounce-reminder bell. There is no single place to see everything about one borrower. This feature adds a dedicated **Borrower Profile** page reached by clicking a borrower's company name, consolidating contact numbers, loan history, bounced-cheque history, and documents — read mostly from data that already exists, with one new piece of real data: multiple custom-labeled phone numbers per borrower.

## 2. Scope

**In scope:**
- A `borrower_contacts` table: multiple labeled, orderable, single-primary phone numbers per borrower, replacing the single `parties.phone` field as the source of truth going forward.
- A non-destructive migration that backfills each borrower's existing `phone` value as their primary contact.
- Add/Edit Borrower form: dynamic phone-number rows (add/remove/relabel), reusing the existing `partnerRow()`/`groupRow()` dynamic-row pattern already in `public/app.js`.
- A new `#/borrowers/:id` page: header, four compact overview stats, Contact Information (with its own inline add/edit/remove), Loan History (all three loan types, correctly scoped per type), Bounced Cheques (historical count + optional detail), consolidated Documents (read-only aggregation of existing per-loan documents), and Notes.
- Clickable company names: Borrowers list and loan detail page header.

**Explicitly out of scope:**
- Any CRM features: no tags, pipelines, risk scores, activity timelines, or charts.
- Document upload/delete from the profile page (stays on the existing Loan Detail page for this version; the profile links to it).
- Any multi-user/role permission system — none exists in this codebase (see §6).
- Any change to interest, mediator commission, cash, installment, or cheque-status logic.
- Dropping the legacy `parties.phone` column (kept, but no longer read or written by the app after this ships).

## 3. Why a New Table, Not `phone2`/`phone3`

A fixed number of extra columns caps the count and gives every "contact type" column the same generic label. The spec requires unlimited, user-labeled, orderable, single-primary numbers — exactly what a child table with a `sort_order` and an `is_primary` flag is for, and exactly the pattern this codebase already uses for one-to-many data (`contributions`, `installments`, `loan_documents` all key off a parent id the same way).

```prisma
model borrower_contacts {
  id           String   @id @db.Uuid
  borrower_id  String   @db.Uuid
  label        String
  phone_number String
  is_primary   Boolean  @default(false)
  sort_order   Int      @default(0)
  created_at   String
  updated_at   String
  borrower     parties  @relation(fields: [borrower_id], references: [id])
  @@index([borrower_id])
}
```

`parties.phone` is left in the schema (dropping a column on the shared Supabase DB is a separate, riskier change nobody asked for) but after this ships nothing reads or writes it. The migration backfills it once, as each borrower's primary contact, and from that point `borrower_contacts` is the only source of truth — there is never a second place a phone number can be edited.

**Validation (no digit-count or format assumptions — Indian numbers vary in length, spacing, and country-code prefixes):**
- `label` and `phone_number`: required, non-empty after trim. A row where both are blank is silently dropped before saving (not an error — it's how the user removes a row they never filled in).
- A row with one side filled and the other blank is invalid and blocks the save with a clear message.
- Exactly one row is primary. If the submitted set has none marked, the first row becomes primary. If more than one is marked, only the first is kept primary (defensive normalization — mirrors the "normalize by actual value, not raw flags" fix already applied to the mediator-commission feature's `"0"`-is-truthy bug).
- `sort_order` is assigned by array position at save time — the client never sends it; the order of the submitted rows *is* the order.

## 4. Save Semantics (Avoiding Accidental Wipe)

The Add/Edit Borrower form and the Borrower Profile's own Contact Information editor both save contacts the same way: the full current list is sent as `contacts: [{label, phoneNumber, isPrimary}, ...]` in the `POST /api/parties` / `PATCH /api/parties/:id` body, and the server replaces all of that borrower's `borrower_contacts` rows in one transaction (delete-then-insert — simplest correct option; nothing else writes this table, so there's no concurrent-edit case to diff against).

`PATCH /api/parties/:id` already treats every field as optional — `data.X===undefined` means "this field wasn't part of this request, leave it alone" (e.g. toggling just `active`). `contacts` follows the same rule: **omitted** (`undefined`) leaves existing contacts untouched; an **empty array** (`[]`, after dropping blank rows) means the user explicitly removed every number. This distinction matters because the profile page's inline contact editor and the Edit Borrower form both PATCH the same endpoint but may touch different fields.

## 5. Loan History Scoping (Per Loan Type)

Reuses the existing borrower-scoping pattern already proven in `/api/parties` (`bounced_cheque_count`) and `/api/parties/:id` (`loans`): `accounts.borrower_id = :id OR accounts.borrower_id` is an organisation member of `:id`. This profile's Loan History query is **narrower** than `/api/parties/:id`'s existing "linked loans" query — it matches only on `borrower_id` (and org membership), never on `manager_id` or a `contributions` row, because those represent this party acting as an investor/manager elsewhere, not as the borrower. That existing endpoint is left completely unchanged; it still serves the Partners tab's and the Directory page's own inline preview exactly as today.

Per type:
- **Solo / Joint**: full row — reference, date, face value, outstanding (`face_paise − collected_paise`), status, "View Loan" link. Joint loans are stored once per loan (not once per investor), so this is already a single row — no de-duplication needed.
- **External**: reference, date, recorded investment/pool amount, and "Through `<manager name>`" in place of outstanding — never a computed borrower outstanding or schedule, because none is tracked for External loans (`classifyAccount` already forbids installments/cheques on External). An External loan only appears here at all if it happens to have `borrower_id` set (the field is optional for External per the existing Add Loan form).

Overview card **Total Loans / Active Loans** count across all three types (matching what Loan History lists). **Total Outstanding** sums only Solo+Joint outstanding — External is naturally excluded since no outstanding is ever computed for it, not by an extra filter.

## 6. Bounced Cheques — Reusing the Existing Query

The overview's **Total Bounced Cheques** figure reuses the exact subquery already in `/api/parties`'s list query (cheque-level `status='BOUNCED'`, joined through `accounts`, already handling organisation-member borrowers). That query is already correct for every requirement in the spec: it's historical and immutable (a cheque's `status` never reverts once bounced — confirmed cheque results "cannot be reversed via the cheque UI" per CLAUDE.md), it predates the bounce-reminder feature (reminders are a side effect of a bounce, not its record of truth), and External loans have no cheques at all so they're excluded automatically. No new aggregate is invented; the optional detail view is a plain list query over `cheques`/`accounts` (same scoping), left-joined to `bounce_reminders` only to show whether a fine was later collected — that resolution flag never feeds back into the count itself.

## 7. Documents — Consolidated, Not Duplicated

No new document table and no new storage path. A new read-only query joins `loan_documents` → `accounts` using the same borrower-scoping as Loan History, returning each document plus which loan it belongs to. Preview/download reuse the existing signed-URL route (`GET /api/accounts/:accountId/documents/:docId/url`) unchanged — the profile page already has each row's `account_id` from the join, so it calls the same endpoint the Loan Detail page already calls. Upload and delete remain on the Loan Detail page for this version; the profile's Documents section links to the relevant loan. Because this is a live query (not a cache of file state), anything uploaded or deleted from a loan's own Documents tab is reflected the next time the profile is loaded — there is nothing to keep in sync.

## 8. No Missing Fields Invented

The `parties` table has no `email` column. The spec's "contact person, email" phrasing is addressed by showing what already exists — `contact_name` — and not adding an email field, since none was asked for as a specific, separate requirement and none exists today.

## 9. Security — Documented Gap, Not a Fabricated System

Direct inspection this session (again) confirms: there is one `users` row (created once via `/api/setup`), `sessions` carries no role column, and nothing in this codebase distinguishes Admin/Owner/Employee. "Backend-enforced authorization" today means exactly one thing everywhere in this app: a valid session cookie. This feature adds no new exposure beyond that baseline — every new query is scoped by the borrower id in the URL (never trusts a client-supplied name), exactly like the existing `/api/parties/:id` and `/api/accounts/:id/documents` routes it extends. Cross-borrower ID manipulation (requesting another borrower's profile by guessing their id) is bounded by the same mechanism that already bounds it for `/api/accounts/:id` today: a valid session can read any record, because the app has no narrower concept of "whose record this is" to check against. This is an existing, pre-this-feature limitation, not something this feature introduces or can fix in isolation — and per the request's own instruction, it is documented here rather than papered over with a fake permission check. `CLAUDE.md` gets a short note under Auth & Security recording this gap.

The profile's overview stats (Total Outstanding, Bounced Cheques) only ever aggregate Solo/Joint loans — the same scope the Business Dashboard already exposes to any session — so the profile introduces no new way to infer restricted External/personal figures that a session couldn't already see via `/api/dashboard/personal` or the loan list.

## 10. UI Shape

Single page, no tabs-within-tabs, no charts:

```
[Back to Borrowers]
Company Name                                    [Edit Borrower] [Add Loan]
Address · Contact person

[Total Loans] [Active Loans] [Total Outstanding] [Bounced Cheques]

Contact Information                    Loan History  [All|Active|Closed]
 Phone Number (Primary)  +91...  [copy][edit][remove]  Ref | Date | Type | Face | Outstanding | Status | View
 Phone Number 2          +91...  [copy][edit][remove]  ...
 [+ Add Phone Number]

Bounced Cheques: 3                     Documents
 (optional expandable detail table)     filename · category · loan ref · date  [Preview][Download][Open Loan]

Notes
 (read-only, from existing field)
```

Empty-state copy, verbatim: "No loans recorded for this borrower.", "No documents attached to this borrower's loans.", "No contact numbers added."
