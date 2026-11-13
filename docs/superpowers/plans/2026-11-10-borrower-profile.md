# Borrower Profile System & Multiple Contact Numbers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every borrower a dedicated profile page (contacts, loan history, bounced-cheque history, documents) reached by clicking their company name, backed by a normalized multi-contact table that replaces the single `phone` field.

**Architecture:** One new child table (`borrower_contacts`) with a non-destructive backfill migration. Party create/update gains transactional replace-all contact saving. One new aggregation endpoint (`GET /api/parties/:id/profile`) composes data from four existing scoping patterns (accounts-by-borrower, bounced-cheque count, loan_documents, bounce_reminders) with zero changes to any of those existing queries or to interest/cash/cheque logic. Frontend adds one new hash route and reuses the existing dynamic-row pattern (`partnerRow()`/`groupRow()`) for contact rows.

**Tech Stack:** Node.js/TypeScript, Prisma/PostgreSQL, vanilla JS frontend (`public/app.js`), hand-rolled `node:http` routes in `server.prisma.ts`.

**Spec:** `docs/superpowers/specs/2026-11-10-borrower-profile-design.md`

## Global Constraints

- All money stays integer paise (`BigInt`); no new floating-point arithmetic.
- No change to `calculateLoan`, `contributions`, `allocate`, `postLoanCash`, `business-analytics.ts`, `personal-analytics.ts`, `classifyAccount`, or cheque-status transitions.
- `parties.phone` column is kept in the schema; the migration reads it once for backfill and nothing else ever writes to or reads from it afterward.
- No digit-count or phone-format validation — only non-empty-after-trim on `label` and `phoneNumber`.
- Every new query scopes by the borrower id in the URL, never a client-supplied name (matches existing `/api/parties/:id` pattern).
- Frontend stays vanilla JS in `public/app.js` and existing CSS files; no new named `id` attributes on dynamically-added form rows (use classes, like `partnerRow()`/`groupRow()`) so the two existing `node:vm` frontend tests' hardcoded field mocks (`tests/loan-filters-status.test.ts`, `tests/edit-loan-and-company-layout.test.ts`) are not affected.
- `PATCH /api/parties/:id`: `data.contacts === undefined` must leave existing contacts untouched; only an explicit array (including `[]`) replaces them.

## Review Focus

- A borrower with zero contacts (migration backfill skips blank `phone`, or all rows later removed) — profile page and Add Loan autocomplete must not crash, and the Contact Information section shows the "No contact numbers added." empty state.
- An External loan with `borrower_id` set — Loan History must show it with "Through `<manager>`" and no invented outstanding figure, and it must not be double-counted into Total Outstanding.
- A borrower that is an organisation with member sub-parties — Loan History, Documents, and Bounced Cheques must aggregate the members' loans (reuse of the existing org-membership `EXISTS` pattern), matching what `/api/parties` already does for `bounced_cheque_count`.
- Editing a borrower's `active` flag (or any field) without touching `contacts` must not wipe their existing contact rows — the `undefined`-vs-`[]` distinction from Global Constraints.
- Requesting `/api/parties/:id/profile` for an id that is a partner/investor, not a borrower — should 404 or return an empty-but-valid profile, not throw on a missing borrower-only field.

---

### Task 1: `borrower_contacts` table and backfill migration

**Files:**
- Modify: `prisma/schema.prisma` (add `borrower_contacts` model; add `borrower_contacts borrower_contacts[]` relation field to `model parties`)
- Create: `prisma/migrations/20261110_borrower_contacts/migration.sql`
- Test: `tests/borrower-contacts-migration.test.ts` (Postgres integration)

**Interfaces:**
- Produces: table `borrower_contacts(id, borrower_id, label, phone_number, is_primary, sort_order, created_at, updated_at)`, indexed on `borrower_id`. Prisma model name `borrower_contacts` (snake_case, matching `bounce_reminders`/`loan_documents` convention).

- [ ] **Step 1: Write the failing test** — in a `transaction(db, async()=>{...; throw new Error('ROLLBACK_CHECK');})` block (per project's existing Postgres-test pattern): insert a `parties` row with `phone='9876543210'`, run the backfill `INSERT ... SELECT` statement from the migration directly against the test transaction (copy the SQL inline, since migrations themselves aren't re-run inside a test transaction), then assert a `borrower_contacts` row exists for that party with `label='Phone Number'`, `phone_number='9876543210'`, `is_primary=true`, `sort_order=0`. Also insert a second `parties` row with `phone=''` and assert no `borrower_contacts` row is created for it.
- [ ] **Step 2: Run test to verify it fails**
  Run: `npm run test:postgres:current -- --test-concurrency=1 -- tests/borrower-contacts-migration.test.ts`
  Expected: FAIL — `relation "borrower_contacts" does not exist`
- [ ] **Step 3: Add the Prisma model and migration SQL**
  `prisma/schema.prisma`: add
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
  and on `model parties`, add `borrower_contacts borrower_contacts[]`.
  `prisma/migrations/20261110_borrower_contacts/migration.sql`:
  ```sql
  CREATE TABLE "borrower_contacts" (
    "id" UUID PRIMARY KEY,
    "borrower_id" UUID NOT NULL REFERENCES "parties"("id"),
    "label" TEXT NOT NULL,
    "phone_number" TEXT NOT NULL,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL
  );
  CREATE INDEX "borrower_contacts_borrower_id_idx" ON "borrower_contacts"("borrower_id");

  INSERT INTO "borrower_contacts" (id, borrower_id, label, phone_number, is_primary, sort_order, created_at, updated_at)
  SELECT gen_random_uuid(), id, 'Phone Number', phone, true, 0, NOW()::text, NOW()::text
  FROM "parties"
  WHERE phone IS NOT NULL AND trim(phone) <> '';
  ```
  Run `npm run db:deploy && npm run db:generate`.
- [ ] **Step 4: Run test to verify it passes**
  Run: `npm run test:postgres:current -- --test-concurrency=1 -- tests/borrower-contacts-migration.test.ts`
  Expected: PASS
- [ ] **Step 5: Commit**
  ```bash
  git add prisma/schema.prisma prisma/migrations/20261110_borrower_contacts tests/borrower-contacts-migration.test.ts
  git commit -m "feat: add borrower_contacts table with non-destructive phone backfill"
  ```

---

### Task 2: Transactional contacts save + party routes

**Files:**
- Modify: `src/service.prisma.ts` (add `listContacts`, `saveContacts`)
- Modify: `server.prisma.ts` (POST `/api/parties`, PATCH `/api/parties/:id`, GET `/api/parties` list query)
- Test: `tests/party-contacts.test.ts` (Postgres integration)

**Interfaces:**
- Consumes: `transaction(db, fn)`, `run`, `all`, `uuid()`, `now()` from `src/prisma-db.ts` / existing imports already used in `src/service.prisma.ts`.
- Produces:
  - `listContacts(borrowerId: string): Promise<{id,label,phone_number,is_primary,sort_order}[]>` — ordered by `sort_order`.
  - `saveContacts(borrowerId: string, contacts: {label:string,phoneNumber:string,isPrimary?:boolean}[], actor: string): Promise<void>` — drops blank rows, requires both sides filled on the remaining rows (else throws via `fail()`), normalizes primary (none marked → first is primary; multiple marked → only first kept), deletes all existing rows for `borrowerId` and re-inserts in array order inside one `transaction(db, ...)`. Called from the party routes with `data.contacts` only when it is not `undefined`.
  - `GET /api/parties` list rows gain a `primary_phone` field (subquery: `(SELECT phone_number FROM borrower_contacts bc WHERE bc.borrower_id=p.id AND bc.is_primary=true LIMIT 1)`).

- [ ] **Step 1: Write the failing test — create with multiple contacts**
  POST-equivalent service call (or direct `all`/`run` + the new function) creating a party, then `saveContacts(id, [{label:'Phone Number', phoneNumber:'9876543210', isPrimary:true},{label:'Office', phoneNumber:'044-12345678'}], actor)`; assert `listContacts(id)` returns 2 rows in that order, first `is_primary=true`, second `is_primary=false`.
- [ ] **Step 2: Run test to verify it fails**
  Run: `npm run test:postgres:current -- --test-concurrency=1 -- tests/party-contacts.test.ts`
  Expected: FAIL — `saveContacts is not a function`
- [ ] **Step 3: Implement `listContacts`/`saveContacts` in `src/service.prisma.ts`**
  One line on validation: trim both fields per row, drop the row if both are empty, `fail('Each phone number needs a label.')` (or symmetric message) if exactly one side is empty; normalize primary as described in Produces.
- [ ] **Step 4: Run test to verify it passes**
  Run: `npm run test:postgres:current -- --test-concurrency=1 -- tests/party-contacts.test.ts`
  Expected: PASS
- [ ] **Step 5: Write the failing test — blank row dropped, no-primary auto-assigned, both-blank-sides rejected**
  Three assertions in the same test file: `saveContacts(id, [{label:'',phoneNumber:''}])` → `listContacts` returns `[]` (not an error); `saveContacts(id, [{label:'Phone Number',phoneNumber:'123'}])` with no `isPrimary` → the one row is `is_primary=true`; `saveContacts(id, [{label:'Phone Number',phoneNumber:''}])` → rejects (throws).
- [ ] **Step 6: Run test to verify it fails, then passes** (same commands as Steps 2/4) — fix `saveContacts` if any case doesn't already hold.
- [ ] **Step 7: Write the failing test — PATCH `undefined` vs `[]`**
  Wire `saveContacts` into the PATCH `/api/parties/:id` handler in `server.prisma.ts`: only call it when `data.contacts !== undefined`. Test: seed a party with one contact via `saveContacts`, PATCH via the route handler's underlying logic with a body that has no `contacts` key — assert `listContacts` still returns the original row; then PATCH with `contacts: []` — assert `listContacts` returns `[]`.
- [ ] **Step 8: Run test to verify it fails, then wire the route and pass**
  In `server.prisma.ts`: POST `/api/parties` calls `saveContacts(id, data.contacts||[], actor)` only when `data.contacts!==undefined` (an add-borrower submission always sends `contacts`, even if just the one default row, so this is mostly for symmetry with PATCH); PATCH calls `saveContacts(party[1], data.contacts, actor)` only inside `if(data.contacts!==undefined)`, after the existing field updates, inside the same `transaction`-wrapped idempotent block already there. Both calls `invalidateCache()` as the existing code already does.
  Add `primary_phone` subquery to the `/api/parties` list `SELECT`.
  Run: `npm run test:postgres:current -- --test-concurrency=1 -- tests/party-contacts.test.ts`
  Expected: PASS
- [ ] **Step 9: Commit**
  ```bash
  git add src/service.prisma.ts server.prisma.ts tests/party-contacts.test.ts
  git commit -m "feat: transactional multi-contact save for borrowers, replacing single phone field"
  ```

---

### Task 3: Borrower profile aggregation endpoint

**Files:**
- Modify: `src/service.prisma.ts` (add `borrowerProfile`)
- Modify: `server.prisma.ts` (add `GET /api/parties/:id/profile`)
- Test: `tests/borrower-profile.test.ts` (Postgres integration)

**Interfaces:**
- Consumes: `listContacts(borrowerId)` from Task 2; existing `one`/`all` helpers; existing org-membership `EXISTS` subquery pattern (copy the exact shape already used in `/api/parties`'s `bounced_cheque_count` and `/api/parties/:id`'s `loans`, scoped here to `borrower_id` only — never `manager_id`/`contributions`).
- Produces: `borrowerProfile(id: string): Promise<{record, contacts, overview:{totalLoans,activeLoans,outstandingPaise,bouncedChequeCount}, loans:[{id,reference,type,agreementDate,facePaise,collectedPaise,status,managerName}], bounceHistory:[{accountId,reference,amountPaise,bounceDate,resolved}], documents:[{id,accountId,accountReference,originalFilename,category,mimeType,createdAt}]}>`. 404s via `fail('Directory record not found.',404)` if the party doesn't exist. `GET /api/parties/:id/profile` returns this JSON, wrapped in `cachedQuery(`party-profile:${id}`, ...)` like the sibling route, and `invalidateCache()` already covers it since that call clears the whole cache.

- [ ] **Step 1: Write the failing test — Solo+Joint outstanding, org-member aggregation**
  Seed: an organisation party with one member party; a completed-schedule Solo loan `borrower_id` = the member; a Joint loan `borrower_id` = the org itself. Call `borrowerProfile(orgId)`. Assert `overview.totalLoans===2`, `loans.length===2`, and `overview.outstandingPaise` equals the sum of both loans' `face_paise - collected_paise` (use known fixture amounts).
- [ ] **Step 2: Run test to verify it fails**
  Run: `npm run test:postgres:current -- --test-concurrency=1 -- tests/borrower-profile.test.ts`
  Expected: FAIL — `borrowerProfile is not a function`
- [ ] **Step 3: Implement `borrowerProfile` loans/overview portion**
- [ ] **Step 4: Run test to verify it passes**
- [ ] **Step 5: Write the failing test — External loan excluded from outstanding, shown with manager**
  Seed an External loan (`MANAGED_POOL` or `OWN_STAKE_EXTERNALLY_MANAGED`) with `borrower_id` set to the same party, through a configured manager. Assert it appears in `loans` with `type==='EXTERNAL'` and `managerName` set, and that `overview.outstandingPaise` is unchanged from Step 1's value (i.e., the External loan's face value contributes nothing to it).
- [ ] **Step 6: Run test to verify it fails, then passes** — implement the manager-name join (`LEFT JOIN parties m ON m.id=a.manager_id`) and ensure the outstanding sum filters `type IN ('SOLO_SELF_MANAGED','JOINT_SELF_MANAGED')`.
- [ ] **Step 7: Write the failing test — bounced cheques historical count and documents aggregation**
  Seed a confirmed-BOUNCED cheque on one of the Solo loan's installments (predating any `bounce_reminders` row — insert the cheque as BOUNCED directly, no reminder). Seed a `loan_documents` row on each of two different loans for this borrower. Assert `overview.bouncedChequeCount===1` and `documents.length===2`, each with the correct `accountReference`.
- [ ] **Step 8: Run test to verify it fails, then passes** — implement the `bouncedChequeCount` subquery (copy from `/api/parties`) and the `documents` join (`loan_documents` → `accounts`, same borrower scoping).
- [ ] **Step 9: Write the failing test — unknown id 404s**
  `await assert.rejects(() => borrowerProfile(uuid()), /not found/i)`
- [ ] **Step 10: Run test to verify it fails, then passes**
- [ ] **Step 11: Wire the route** in `server.prisma.ts`: `const profileRoute=path.match(/^\/api\/parties\/([a-f0-9-]+)\/profile$/); if(req.method==='GET'&&profileRoute)return respond(res,200,await cachedQuery(`party-profile:${profileRoute[1]}`,()=>borrowerProfile(profileRoute[1])));` (placed before the generic `party` match or after — both are independent `if` blocks, order doesn't matter; the local match variable is deliberately not named `borrowerProfile` to avoid shadowing the imported service function of that name).
  Run the full test file once more to confirm the route-level wiring didn't change anything already green.
- [ ] **Step 12: Commit**
  ```bash
  git add src/service.prisma.ts server.prisma.ts tests/borrower-profile.test.ts
  git commit -m "feat: add borrower profile aggregation endpoint"
  ```

---

### Task 4: Add/Edit Borrower multi-contact form rows

**Files:**
- Modify: `public/app.js` (`renderParties`, the `party-form` section only)
- Test: manual verification only (no named fields change; see Task 6 for why the existing `node:vm` tests are unaffected) — add one Node-level unit test for the pure row-collection helper described below.
- Test: `tests/contact-rows.test.ts` (no-DB, `node --test`)

**Interfaces:**
- Consumes: nothing new — same `field()`/`esc()` helpers already in `public/app.js`.
- Produces: a pure function `collectContactRows(rows: {label:string, phoneNumber:string, isPrimary:boolean}[]): {label:string,phoneNumber:string,isPrimary:boolean}[]` (exported from `public/app.js` the same way other pure helpers there are plain top-level `function`s — no module system change) that drops rows where both fields are blank after trim, and throws `Error('Each phone number needs both a label and a number.')` if exactly one side is blank on a remaining row. This is the function the form's submit handler calls before building the request body, and it's what Task 4's test exercises directly (no DOM needed).

- [ ] **Step 1: Write the failing test**
  ```js
  test('drops fully blank rows, keeps valid ones, rejects half-filled rows', () => {
    assert.deepStrictEqual(collectContactRows([{label:'',phoneNumber:'',isPrimary:false}]), []);
    assert.deepStrictEqual(collectContactRows([{label:'Phone Number',phoneNumber:'123',isPrimary:true}]), [{label:'Phone Number',phoneNumber:'123',isPrimary:true}]);
    assert.throws(() => collectContactRows([{label:'Phone Number',phoneNumber:'',isPrimary:false}]));
  });
  ```
- [ ] **Step 2: Run test to verify it fails**
  Run: `npm test -- tests/contact-rows.test.ts`
  Expected: FAIL — `collectContactRows is not defined`
- [ ] **Step 3: Implement `collectContactRows` in `public/app.js`** near the other small pure helpers (e.g. next to `borrowerName`/`partyDisplay`).
- [ ] **Step 4: Run test to verify it passes**
- [ ] **Step 5: Replace the single `phone` field in `party-form` (borrowers tab only — partners tab keeps its existing single `field('phone',...)`, unchanged) with dynamic rows**
  In `renderParties`, add a `contactRow(data)` function mirroring `partnerRow()`'s shape exactly (class-based, no `id` attributes): a container `div.contact-row` with a text input `.contact-label` (defaulting to `Phone Number` for the first row, `Phone Number N` for each added row — N = current row count + 1), a `tel`-type input `.contact-phone`, a radio or checkbox `.contact-primary` (name shared across rows so only one can be checked, e.g. `name="primaryContact"` — this is a `name`, not an `id`, so it does not collide with the `node:vm` mocks' named-field lookup), and a `.remove-row` button matching `partnerRow()`'s existing remove-button wiring. A `+ Add Phone Number` button (`#addContactRow`, same pattern as `#addPartner`) appends one. On form render for `edit`, pre-populate one row per `record.contacts` entry (from the party list's existing `GET /api/parties` response — extend that response's per-row shape only if needed, or fetch `record.contacts` via the already-loaded `GET /api/parties/:id` data available when `edit` is set); for `add`, start with exactly one empty row (label `Phone Number`, no default primary checked — `collectContactRows` will auto-handle "none marked" via the backend's own normalization in Task 2, but the row itself starts unchecked rather than forcing a UI guess).
- [ ] **Step 6: Update the submit handler** to call `collectContactRows([...document.querySelectorAll('.contact-row')].map(row=>({label:row.querySelector('.contact-label').value, phoneNumber:row.querySelector('.contact-phone').value, isPrimary:row.querySelector('.contact-primary').checked})))`, catch its thrown error into the existing `error(f,err)` display, and set `data.contacts` (removing any reliance on `data.phone`, which `FormData` no longer includes once the field is removed from the form).
- [ ] **Step 7: Run the full no-DB suite**
  Run: `npm test`
  Expected: PASS, same baseline 5 known pre-existing failures as before (notification bell/badge ×3, Bounce Reminders button, dashboard-cheque-navigation) and no new ones.
- [ ] **Step 8: Commit**
  ```bash
  git add public/app.js tests/contact-rows.test.ts
  git commit -m "feat: dynamic multi-contact rows on the Add/Edit Borrower form"
  ```

---

### Task 5: Clickable borrower names + profile page header/overview/Contact Information

**Files:**
- Modify: `public/app.js` (router table, `renderParties` borrower row link, `renderDetail` header link, new `renderBorrowerProfile`)
- Modify: `public/design.css` (or the most relevant existing CSS file — profile card styles, following existing card/section conventions)
- Test: none new for routing glue (covered by Task 7's regression pass); profile-page DOM is verified live per Task 7's browser check, matching this session's established pattern for new pages.

**Interfaces:**
- Consumes: `GET /api/parties/:id/profile` (Task 3), `collectContactRows` (Task 4) reused for the profile's own inline contact editor, `esc`/`pill`/`fmt`/`empty`/`shell` helpers already in `public/app.js`.
- Produces: hash route `#/borrowers/:id` → `renderBorrowerProfile(id)`. Borrower-tab company-name links in `renderParties` point here instead of the in-page `#/parties?tab=borrowers&id=` anchor (partners tab is untouched). `renderDetail`'s `headerName` wraps the borrower name in `<a href="#/borrowers/${a.borrower_id}">` when `a.borrower_id` is truthy.

- [ ] **Step 1: Wire the route** — find the router's hash-dispatch table (where `#/parties`, `#/loans/:id` etc. are matched) and add a `#/borrowers/:id` entry calling `renderBorrowerProfile(id)`.
- [ ] **Step 2: Change the borrower-tab link** in `renderParties`'s table row template from `href="#/parties?tab=${tab}&id=${p.id}"` to, when `tab==='borrowers'`, `href="#/borrowers/${p.id}"` (partners tab keeps the original href unchanged).
- [ ] **Step 3: Change the loan-detail header link** — in `renderDetail`, replace `headerName`'s plain `<h1>${esc(borrowerName(a)||...)}</h1>` with a conditional: when `a.borrower_id` is set, `<h1><a class="text-link" href="#/borrowers/${a.borrower_id}">${esc(borrowerName(a))}</a></h1>`; otherwise the existing plain text.
- [ ] **Step 4: Write `renderBorrowerProfile(id)`** — fetch `/parties/${id}/profile`; render via `shell('parties', ..., 'Borrower Profile')` (reuse the `parties` nav-active key so the sidebar highlights Directory, matching how other sub-pages reuse their parent's shell key): a "← Back to Borrowers" link to `#/parties?tab=borrowers`, header (`record.name`, `record.address`, `record.contact_name`, "Edit Borrower" button linking to `#/parties?tab=borrowers&edit=${id}`, "Add Loan" button that does `sessionStorage.setItem('newDirectorySelection', JSON.stringify({id,role:'borrower'}))` then `location.hash='#/new'` — reusing the exact mechanism `renderNew` already reads at its `selectedRaw` block), four overview tiles (`overview.totalLoans`, `overview.activeLoans`, `fmt(overview.outstandingPaise)`, `overview.bouncedChequeCount`).
- [ ] **Step 5: Contact Information section** — list `contacts` (label, phone, "Primary" `pill()` on the primary row, a copy button using `navigator.clipboard.writeText`, a `tel:` link on the phone number, inline Edit (swaps the row for label/phone inputs + Save/Cancel) and Remove (`confirm()` then re-PATCH) buttons), a "+ Add Phone Number" row matching Task 4's `contactRow()` shape, and a single Save that PATCHes `/parties/${id}` with `{contacts: collectContactRows(currentRows)}` — reusing `collectContactRows` from Task 4 so both forms validate identically. Empty state: "No contact numbers added."
- [ ] **Step 6: Run the full no-DB suite**
  Run: `npm test`
  Expected: PASS, same known baseline failures, no new ones.
- [ ] **Step 7: Commit**
  ```bash
  git add public/app.js public/design.css
  git commit -m "feat: add Borrower Profile page with header, overview, and contact management"
  ```

---

### Task 6: Loan History, Bounced Cheques, Documents, Notes sections

**Files:**
- Modify: `public/app.js` (`renderBorrowerProfile`, plus two small new helpers `borrowerDocumentsTable(docs)` and `wireBorrowerDocumentActions()` — not a reuse of the single-loan `documentsTable`/`wireDocumentActionButtons`, since each row here belongs to a different loan; reuses `documentCategoryLabel`, `humanSize`, `shortDate`, `pill`, `esc`)
- Modify: `public/design.css` (or relevant file)

**Interfaces:**
- Consumes: `loans`, `bounceHistory`, `documents`, `record.notes` from the Task 3 profile response.
- Produces: nothing consumed elsewhere — this task completes the page.

- [ ] **Step 1: Loan History section** — table (Reference, Date, Type, Face Value, Outstanding, Status, "View Loan" → `#/loans/${loan.id}`) with an All/Active/Closed filter (three buttons/pills toggling a client-side `.hide` class on rows by `status`, same pattern as `#directorySearch`'s row-hiding). Solo/Joint rows show `fmt(facePaise - collectedPaise)` under Outstanding; External rows show `Through ${managerName}` and `—` under Outstanding. Empty state: "No loans recorded for this borrower."
- [ ] **Step 2: Bounced Cheques section** — "Total Bounced Cheques: N" line (`overview.bouncedChequeCount`, dash if 0 matching the existing `—` convention used elsewhere for zero); below it, a collapsible (`<details>`) table from `bounceHistory` (loan reference, amount, bounce date, resolved Yes/No) — omit the table entirely (just the count line) if `bounceHistory` is empty.
- [ ] **Step 3: Documents section** — `borrowerDocumentsTable(documents)` (filename, `documentCategoryLabel(category)` pill, loan reference, upload date, Preview/Download buttons carrying `data-account-id`/`data-id`, "Open Loan" link to `#/loans/${accountId}`), optional loan-reference filter dropdown (client-side, same row-hiding pattern as Loan History's filter). `wireBorrowerDocumentActions()` reads each button's `data-account-id` to call the existing `GET /api/accounts/${accountId}/documents/${docId}/url?mode=...` endpoint and `window.open` the result, exactly like `wireDocumentActionButtons` does for a single loan. Empty state: "No documents attached to this borrower's loans."
- [ ] **Step 4: Notes section** — read-only `record.notes` display (omit the section entirely if blank, matching how other optional fields are hidden elsewhere in this codebase).
- [ ] **Step 5: Update `CLAUDE.md`** — add `borrower_contacts` to the Database Schema table (one row: "Multiple labeled, orderable phone numbers per borrower. One `is_primary` per borrower. Supersedes `parties.phone` for display/edit — that column is kept but no longer read or written."), add `GET /api/parties/:id/profile` to the API Routes table, and add one line under Auth & Security recording the documented gap from spec §9 (no Admin/Owner/Employee roles exist; every route scopes by record id only).
- [ ] **Step 6: Run the full no-DB suite**
  Run: `npm test`
  Expected: PASS, same known baseline failures, no new ones.
- [ ] **Step 7: Commit**
  ```bash
  git add public/app.js public/design.css CLAUDE.md
  git commit -m "feat: add Loan History, Bounced Cheques, Documents, and Notes to Borrower Profile"
  ```

---

### Task 7: Full regression pass and live verification

**Files:** none (verification only)

- [ ] **Step 1:** Run `npm run typecheck` — Expected: no new errors.
- [ ] **Step 2:** Run `npm test` — Expected: PASS, only the 5 known pre-existing baseline failures.
- [ ] **Step 3:** Run `npm run test:postgres:current -- --test-concurrency=1` — Expected: PASS, only the 2 known pre-existing baseline failures (`delete-loan-and-party.test.ts`, `prisma-smoke.test.ts`).
- [ ] **Step 4:** Start the dev server and use Playwright to render the Borrowers list, a Borrower Profile page (organisation-with-members fixture, a Solo-only fixture, and a borrower with an External loan if one exists in current data), the Add/Edit Borrower form's multi-contact rows, and a loan detail page's clickable borrower name — screenshot each, confirm no broken layout, confirm empty states render their exact copy where applicable.
- [ ] **Step 5:** Commit any fixup from Steps 1–4 if needed; otherwise this task produces no commit.

---

## Deferred / Not Built (ledger for the user)

- Document upload/delete from the profile page — stays on Loan Detail for this version, per spec §7.
- Dropping the legacy `parties.phone` column — kept for now (spec §3); a future cleanup migration can drop it once confirmed nothing external reads it.
- Any Admin/Owner/Employee permission enforcement — documented gap (spec §9), not built, matching the Document Management feature's precedent this session.
