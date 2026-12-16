# Clean slate and Through for anyone — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove every owner / Through-person name and env key from Vouch, and let any partner be the one a Through loan goes through, with optional money partners in any split.

**Architecture:** `accounts.manager_id` already stores who a Through loan goes through. The arrangement is derived from the loan (no money partners → `OWN_STAKE_EXTERNALLY_MANAGED`, else `MANAGED_POOL`) instead of from a fixed manager list. Reports that had fixed Ganesh / True Finance sections group by `manager_id` (one section per through-partner, ordered by name). No schema change.

**Tech Stack:** Node 24 ESM TypeScript (no build), Prisma 7 raw SQL helpers, vanilla `public/app.js`, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-16-clean-slate-through-design.md`

## Global Constraints

- Money is integer paise (`BigInt`), half-up; contributions reconcile exactly via `allocate()`.
- Writes stay transactional, idempotent, audited. Every new route goes in `src/auth/permissions.ts`.
- Owner ≠ actor: whose money = `getOwnerPartyId()`.
- A through-partner is any active party whose roles match `INVESTOR` or `MANAGER` (the directory's Partners tab), never the owner. They never put money in: they cannot be a contributor on that loan.
- No string `Ayyappan`, `Priyam`, `Ganesh`, `True Finance`, `FINFAM_GANESH_MANAGER_ID`, `FINFAM_TRUE_FINANCE_MANAGER_ID` remains in `src/`, `server.prisma.ts`, `public/`, `scripts/`, `.env.example`, `tests/` or `CLAUDE.md` (check: Task 8). Old docs under `docs/superpowers/` and legacy `server.ts` / `src/service.ts` / `src/db.ts` are left alone.
- On screen the owner is "You" (labels: "Your share", "You paid from", "Leave a share for you"). The product name is the business name from settings, falling back to "Vouch".
- Report filter keys: `self` (collections) / `solo`, `joint` (outstanding), and through-partner party UUIDs. Unknown keys are ignored; empty means all.
- Unit tests: `npm test` (set `DATABASE_URL=postgresql://nobody@127.0.0.1:1/none` when there is no `.env`). DB tests are updated but only run via `npm run test:postgres` on an isolated test DB; never `test:postgres:current`, `db:deploy` or seed scripts.

## Review Focus

- A loan where the through-partner is also sent as a money partner → refused ("The partner it goes through cannot put money in.").
- Editing a Through loan to add the first money partner (or remove the last) re-derives the arrangement; refused when contributors are locked (distribution exists / payments exist), same rules as today.
- A through-partner later made inactive still appears as a section in reports for their existing loans.
- Two through-partners with the same name stay separate sections (grouped by id, label by name).
- Old filter URLs with `only=ganesh,trueFinance` or `?manager=ganesh` do not error: unknown keys ignored, Pending falls back to the first partner.

---

### Task 1: Derive the Through arrangement; delete fixed manager ids

**Files:**
- Modify: `src/domain/accounts.ts`
- Delete: `src/external-managers.ts`
- Test: `tests/three-loan-types.test.ts`, `tests/mediator-rule.test.ts`, `tests/domain.test.ts` (drop manager-id/env cases)

**Interfaces:**
- Produces: `throughArrangement(moneyPartnerCount: number): 'OWN_STAKE_EXTERNALLY_MANAGED' | 'MANAGED_POOL'` in `src/domain/accounts.ts`. `classifyAccount` unchanged in signature; it additionally throws `'The partner it goes through cannot put money in'` when `externalManagerId` is in `contributorIds`.

- [ ] Step 1: tests — `throughArrangement(0)==='OWN_STAKE_EXTERNALLY_MANAGED'`, `throughArrangement(2)==='MANAGED_POOL'`; `classifyAccount({type:'EXTERNAL',arrangement:'MANAGED_POOL',externalManagerId:'m',ownerId:'o',contributorIds:['o','m'],hasSchedule:false})` throws. Remove tests that import `external-managers.ts`.
- [ ] Step 2: run `npm test` → new tests fail.
- [ ] Step 3: implement; delete `src/external-managers.ts`.
- [ ] Step 4: `npm test` passes for these files (service imports fixed in Task 2; typecheck may fail until then).
- [ ] Step 5: commit with Task 2.

### Task 2: Service — create/edit Through loans; through-partner list route

**Files:**
- Modify: `src/service.prisma.ts` (`createAccount` ~L90–112, `updateAccount` ~L169–265, `jointPartnerRoleSql`), `server.prisma.ts` (replace `/api/external-managers` ~L232), `src/auth/permissions.ts`
- Test: `tests/installment-actions.test.ts`, `tests/part-payments.test.ts`, `tests/borrower-profile.test.ts`, `tests/prisma-smoke.test.ts`, `tests/server-rules.test.ts`, `tests/expected-collections.test.ts`, `tests/joint-partners.test.ts` (DB; stop setting env ids, create their own through-partner party with role `INVESTOR`)

**Interfaces:**
- Consumes: `throughArrangement` (Task 1).
- Produces: `listThroughPartners(): Promise<{id:string;name:string;active:boolean}[]>` in `src/service.prisma.ts` — parties that are `manager_id` of at least one `EXTERNAL` loan, ordered by `name, id`. Route `GET /api/through-partners` (page `loans`). `GET /api/external-managers` removed.
- Create/update input for Through: `managerId` (through-partner), `partners` optional (same shape as Joint), `arrangement` ignored if sent.

- [ ] Step 1: DB tests — create Through with no partners → arrangement `OWN_STAKE_EXTERNALLY_MANAGED`, one contribution (owner); with one money partner FACE_SHARE 5L of 25L → `MANAGED_POOL`, contributions reconcile to face; managerId also in partners → 400 "The partner it goes through cannot put money in."; managerId = owner → 400; edit adds first money partner → arrangement becomes `MANAGED_POOL`; `listThroughPartners` returns the partner once.
- [ ] Step 2: (DB tests run only on isolated DB) — `npm run typecheck` fails until implemented.
- [ ] Step 3: implement. Through-partner check: `SELECT id FROM parties WHERE id=? AND active=true AND (roles ILIKE '%INVESTOR%' OR roles ILIKE '%MANAGER%') AND id<>owner` (edit: allow the loan's current inactive partner unchanged). Money partners on Through use the same role check as Joint. Remove "Select Ganesh or True Finance", "does not allow that contributor", and the "changing Through would change this arrangement" refusal (arrangement now re-derived; contributor locks still apply). Owner messages → "You must keep a positive share." / "You are already a contributor; choose a different partner."
- [ ] Step 4: `npm run typecheck` and `npm test` pass.
- [ ] Step 5: commit `feat: Through loans go through any partner`.

### Task 3: Reports group by through-partner

**Files:**
- Modify: `src/domain/collections-filter.ts`, `src/expected-collections.ts`, `src/cheque-pdf.ts` (expected PDF sections), `src/through-pending.ts`, `src/domain/through-pending.ts` (if keyed), `src/domain/outstanding.ts`, `src/outstanding.ts`, `src/outstanding-pdf.ts`, `src/personal-analytics.ts` (External by Through), `server.prisma.ts` (`?partner=` for pending)
- Test: `tests/collections-filter.test.ts`, `tests/outstanding.test.ts`, `tests/through-pending.test.ts`, `tests/expected-collections.test.ts`, `tests/outstanding-db.test.ts`

**Interfaces:**
- `parseCollectionSections(raw: string|null): string[]` → `'self'` and UUIDs; `[]` = all.
- `ExpectedSection = { key: string /* 'self' | partnerId */; label: string; rows; count; amount }`; Through sections one per `manager_id` ordered by partner name, then id.
- `pendingThrough(partnerId?: string): PendingReport` with `PendingReport = { partnerId: string|null; partnerName: string; partners: {id,name}[]; asOf; parties; count; amount }`; missing/unknown id → first partner by name; no through loans → empty report with `partnerId:null`.
- `OutstandingSectionKey = 'solo' | 'joint' | string /* partnerId */`; `buildOutstanding(loans, ownerPartyId, only, range)` (the `ids` parameter is removed); `sectionOf(loan)` returns `'solo' | 'joint' | loan.manager_id`. Every Through section and party carries `loanOwed` (whole) and `owed` (yours); partners' share = `loanOwed − owed`. Section label = through-partner name.
- Personal analytics "External by Through": one row per through-partner `{partnerId,name,netPaise}`.

- [ ] Step 1: tests — collections filter keeps `self` + UUID, drops `ganesh`; `buildOutstanding` with two through-partners gives two sections labelled by name, each with `loanOwed` ≥ `owed`; a pool with a 50% money partner on a 10L loan, nothing received → `loanOwed=10L`, `owed=5L`; same-name partners stay two sections; pending with unknown id falls back to first partner.
- [ ] Step 2: run → fail.
- [ ] Step 3: implement; PDFs print each Through section's three columns (Total · Your share · Partners' share) and the Overall adds only yours (as True Finance did).
- [ ] Step 4: `npm test`, `npm run typecheck` pass.
- [ ] Step 5: commit `feat: reports group Through by partner`.

### Task 4: Add Loan / Edit Loan — Through with optional money partners

**Files:**
- Modify: `public/app.js` (Add Loan ~L807–916, Edit Loan ~L963–1140)
- Test: `tests/edit-loan-and-company-layout.test.ts`, `tests/three-loan-types.test.ts` UI parts, new cases in `tests/business-setup-ui.test.ts` style harness if simpler

**Interfaces:**
- Consumes: `/api/parties` (partners = active, roles `INVESTOR|MANAGER`, not owner).
- Sends Through: `{type:'EXTERNAL', managerId, partners:[{partyId,amount}], basis, ...}`; no `arrangement`, no pool-owner field.

- [ ] Step 1: UI tests — Through shows a "Goes through" select listing partners; the Contributors section is available on Through (optional, may be empty); a partner chosen as "Goes through" is not offered as a money partner; submit body has no `arrangement`; no element `#poolOwners` / `#editPoolOwners`; no text "Ganesh", "True Finance", "Ayyappan".
- [ ] Step 2: run → fail.
- [ ] Step 3: implement: drop `/external-managers` fetch, `poolOwners`/`poolSplit`/`poolGaneshId`, edit `poolGanesh` logic; reuse Joint partner rows, equal auto-split and basis switch for Through; owner remainder text "Your share".
- [ ] Step 4: `npm test` passes.
- [ ] Step 5: commit `feat: Add/Edit Loan Through with any partner`.

### Task 5: Report screens use partner sections; My share / Whole loan switch

**Files:**
- Modify: `public/app.js` (collections tabs ~L314–390, `OUTSTANDING_TYPES` ~L478–500, personal analytics panels ~L520–524, `poolOwnersTag` ~L587, `dashboardPartnerColor` ~L273, loan page Through figures), `src/service.prisma.ts` (`accountView`: add `myShare`)
- Test: `tests/activity-party-ui.test.ts`, `tests/dashboard-navigation.test.ts`, UI tests for collections/outstanding/loan page

**Interfaces:**
- Consumes: `/api/through-partners`, report shapes from Task 3.
- `accountView(id).myShare` for EXTERNAL loans: `{ facePaise, netPaise, profitPaise, receivedPaise, owedPaise }` (from the owner's contribution; received/owed via `ownShareOf`); `null` for Solo/Joint.
- UI: loan page of a Through loan shows a two-button switch **My share** (default) / **Whole loan** swapping the hero figures; state kept in a closure, not `dataset`.
- `poolOwnersTag(a)` → "You + N partners" when `partner_ids` has more than the owner, else nothing.
- `dashboardPartnerColor(row)`: owner green, others from a fixed palette by order (no name regex).

- [ ] Step 1: UI tests — collections Show filter renders "Solo / Joint" + one chip per through-partner from the fake `/api/through-partners`; Pending picker lists them and requests `?partner=<id>`; outstanding sections labelled by partner name with three columns; Through loan page switch toggles figures between `myShare` and whole amounts.
- [ ] Step 2: run → fail.
- [ ] Step 3: implement.
- [ ] Step 4: `npm test` passes.
- [ ] Step 5: commit `feat: partner sections and My share switch`.

### Task 6: Names out of screens, PDFs and server text

**Files:**
- Modify: `public/app.js` (labels such as `'Ayyappan Solo'`→`'Solo'`, `'AYYAPPAN AND '`→`'YOU AND '`, login brand `AF`→initials of "Vouch", sidebar fallback `'Priyam Finance'`→`'Vouch'`, "Ayyappan paid from"→"You paid from", personal panel captions), `public/index.html` (`<title>Vouch</title>`), `src/schedule-pdf.ts` (producer/creator `Vouch`), `server.prisma.ts` (statement title `${businessName||'Vouch'} — Personal Cash Statement`; first `/api/setup` owner party named from the username instead of a fixed name), `src/cash.prisma.ts`, comments in `src/domain/*.ts`, `src/outstanding*.ts`, `src/personal-analytics.ts`
- Test: existing UI/unit tests updated for new strings.

- [ ] Step 1: update test expectations to the new strings; add a test that `/api/setup` creates the owner party named after the username (DB test).
- [ ] Step 2: run → fail.
- [ ] Step 3: implement.
- [ ] Step 4: `npm test`, `npm run typecheck` pass.
- [ ] Step 5: commit `chore: remove owner names`.

### Task 7: Seed/test scripts and env

**Files:**
- Modify: `scripts/seed-test-database.ts` (baseline = owner login + owner party + cash cutover; no fixed manager parties), `scripts/seed-loans.ts`, `scripts/demo-seed.ts`, `scripts/seed-design-cash.ts` (neutral sample names: owner "Owner", partners "Partner A/B", through-partners "Agent One/Two", borrowers "Sample Traders" etc.), `.env.example` (drop the two keys), `scripts/test-postgres-isolated.ts` if it sets them.

- [ ] Step 1: `grep` the scripts for the env keys and names; edit.
- [ ] Step 2: `node --check` each edited script; do **not** run any of them.
- [ ] Step 3: commit `chore: neutral seed data, no manager env keys`.

### Task 8: CLAUDE.md and the no-names check

**Files:**
- Modify: `CLAUDE.md` (Through section rewritten to the new rule; remove env keys from Env; "Ayyappan" → "the owner"/"you"; Outstanding/Collections/Pending sections describe per-partner grouping and `?partner=`; routes table `GET /api/through-partners`)

- [ ] Step 1: rewrite the sections.
- [ ] Step 2: run `grep -rniE "ayyappan|priyam|ganesh|true finance|FINFAM_(GANESH|TRUE_FINANCE)" src server.prisma.ts public scripts tests .env.example CLAUDE.md --exclude-dir=generated` and exclude legacy `server.ts`, `src/service.ts`, `src/db.ts` → no output.
- [ ] Step 3: `npm run typecheck` and `npm test` pass.
- [ ] Step 4: commit `docs: CLAUDE.md for generic Through`.
