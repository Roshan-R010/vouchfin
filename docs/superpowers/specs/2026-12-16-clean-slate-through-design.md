# Clean slate and Through for anyone — design

Date: 2026-12-16 · Status: approved · Vouch only (not for priyamfin.in)
Built after Late and Home/Setup are merged.

## Why

Vouch is for any lender. Today the code knows one owner (Ayyappan, Priyam Finance) and two fixed
Through people (Ganesh, True Finance) whose ids live in `.env` with hard-coded fallbacks. A new
lender would need someone to edit config files. Nothing about a lender's people should be in code.

## People

Three kinds, nothing else: **Me** (the business owner), **Borrowers**, **Partners**. Anyone a loan
goes *through* is a Partner, and so is anyone we do a Joint loan with.

## Goals

1. **No names in code or screens.** "Ayyappan" → "You" / "Me" in screens and PDFs; "Priyam
   Finance" → "Vouch" (or the business name from settings where shown). Sample/seed scripts use
   neutral sample names. Docs (CLAUDE.md) updated to describe the generic product.
2. **No keys.** Delete `src/external-managers.ts` fixed ids, `FINFAM_GANESH_MANAGER_ID`,
   `FINFAM_TRUE_FINANCE_MANAGER_ID` (code, `.env.example`, tests, docs).
3. **Through for anyone.** Add Loan → Through:
   - pick the **partner the loan goes through** (any Partner; they collect, they never put money in);
   - optionally add **partners who put money in with me**, any split, exactly like Joint rows
     (Share of loan amount / Cash given switch, equal auto-split, my remainder).
   - The stored `arrangement` is derived, never chosen: no money partners →
     `OWN_STAKE_EXTERNALLY_MANAGED`; one or more → `MANAGED_POOL`. The through-partner can never be a
     money partner on that loan.
   - The old "Whose money: Only me / me and Ganesh half each" choice is removed (money partner rows
     replace it). Edit Loan follows the same rules (existing locks on contributors stay).
4. **Grouping by through-partner instead of fixed sections**:
   - Cheque Schedule → **My collections**: Solo / Joint cheques, then one section per through-partner
     (by name), each with a subtotal; Show filter = Solo / Joint + each through-partner that has
     loans (`only=self,<partnerId>,…`).
   - **Pending** tab: a picker of through-partners (default the first by name), same report per
     partner (`?partner=<id>`).
   - **Outstanding** (data kept; page hidden with Personal later): sections Solo · Joint · one per
     through-partner; every Through section shows **Total · Your share · Partners' share**.
5. **My share / Whole loan switch** on a Through loan's page and on its rows in loan lists and
   Outstanding: My share = my money in, my interest, my part of what's received and owed; Whole loan
   = full amounts. Default: My share.
6. **Empty start.** The app's database starts with no borrowers, partners or loans, only the login and
   owner party. (Clearing existing data is a separate, explicitly confirmed step — see Open.)

## Non-goals

- No change to Solo/Joint maths, cheques, Late, cash ledger internals.
- The through-partner putting money in (can be added later if a lender asks).
- Multi-lender separation, payment.

## Approaches considered

1. **Derive Through behaviour from the loan itself (chosen).** `manager_id` already stores who it
   goes through; arrangement follows from whether money partners exist. No new table, no flags.
2. Mark partners in the directory as "Through" with a kind (stake/pool). An extra setting the lender
   has to understand; the kind is already visible from the loan. Rejected.
3. Keep two fixed slots but make them editable in settings. Still caps a lender at two, still
   special-cases names. Rejected.

## Open (needs the user)

- **Which database does this repo's `.env` point at?** If it is the live priyamfin.in database, it
  must not be touched; Vouch needs its own Supabase project before any clearing or migration.
