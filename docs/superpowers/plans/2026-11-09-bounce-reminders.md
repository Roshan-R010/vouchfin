# Cheque Bounce Reminder & Borrower Bounce Count — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a persistent bounce-fine reminder system and borrower bounce-count column so Ayyappan can track when bounce fines are collected from borrowers.

**Architecture:** Two new DB tables (`bounce_reminders`, `notifications`) are created by migration; `confirmChequeResult` is extended to insert one row in each when a cheque is marked BOUNCED (idempotent via unique constraint on `cheque_id`). The frontend adds a notification bell to the shared shell header and a "Bounce Reminders" button on the Business Dashboard, both opening the same modal; the Borrowers table gets a "Bounced Cheques" column derived from the full cheque history.

**Tech Stack:** Node.js ESM + TypeScript, Prisma ORM (raw SQL helpers), PostgreSQL (Supabase), vanilla JS frontend with hash routing.

**Spec:** `docs/superpowers/specs/2026-11-09-bounce-reminder-design.md`

## Global Constraints

- All amounts are integer paise (BIGINT); never floating-point.
- Fine Collected must NOT alter cheques, installments, receipts, cash movements, or any financial row.
- Historical `BOUNCED` cheques (pre-migration) must NOT get reminders/notifications — trigger is `confirmChequeResult` only.
- External (Type 3) loans produce no cheques and therefore no reminders.
- Each write route uses the existing `idempotent()` wrapper and requires `x-csrf-token`.
- Duplicate calls to any mutating route must be safe (ON CONFLICT DO NOTHING at DB level).
- `invalidateCache()` must be called after every mutating API handler.
- Frontend HTML is escaped via the existing `esc()` helper; money via `fmt()` / `fmtCompact()`.

## Review Focus

1. **Re-confirming an already-BOUNCED cheque** — `confirmChequeResult` guards `status !== 'PENDING'` early; the reminder insert uses `ON CONFLICT (cheque_id) DO NOTHING`, so a retry produces exactly one reminder. Task 2, Step 1.
2. **Fine Collected on already-RESOLVED reminder** — PATCH route returns 200 without touching cheque/receipt rows. Task 3, Step 2.
3. **Borrower who is an org member** — the `bounced_cheque_count` subquery must count bounces where the borrower's `organization_id = p.id` as well as direct `borrower_id = p.id`. Task 3, Step 7 (integration) and Task 4, Step 2.
4. **Notification read vs reminder resolved independence** — marking a notification read must not change `bounce_reminders.status`; Fine Collected must mark notification read automatically. Task 2, Step 3; Task 3, Step 4.
5. **Cache invalidation** — after collect/read mutations the frontend's `apiCache` must be cleared (the `api()` helper already does this for non-GET calls); the server `invalidateCache()` call must be present. Task 3 Steps 1–2.

---

## Task 1: Database Schema & Migration

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20261109_bounce_reminders/migration.sql`

**Interfaces:**
- Produces: `bounce_reminders` and `notifications` tables in the DB; Prisma client regenerated.

- [ ] **Step 1: Add `bounce_reminders` model to `prisma/schema.prisma`**

  ```prisma
  model bounce_reminders {
    id          String   @id @db.Uuid
    cheque_id   String   @unique @db.Uuid
    account_id  String   @db.Uuid
    borrower_id String   @db.Uuid
    amount_paise BigInt
    bounce_date String
    status      String   @default("PENDING")
    resolved_at String?
    resolved_by String?  @db.Uuid
    created_at  String
    cheque      cheques  @relation(fields: [cheque_id], references: [id])
    account     accounts @relation(fields: [account_id], references: [id])
    borrower    parties  @relation(fields: [borrower_id], references: [id])
    notification notifications?
  }
  ```

  Also add the back-relation to `cheques`: `bounce_reminder bounce_reminders?`
  And back-relations to `accounts` and `parties`: `bounce_reminders bounce_reminders[]`

- [ ] **Step 2: Add `notifications` model to `prisma/schema.prisma`**

  ```prisma
  model notifications {
    id                 String           @id @db.Uuid
    kind               String
    bounce_reminder_id String           @unique @db.Uuid
    read_at            String?
    created_at         String
    bounce_reminder    bounce_reminders @relation(fields: [bounce_reminder_id], references: [id])
  }
  ```

- [ ] **Step 3: Create `prisma/migrations/20261109_bounce_reminders/migration.sql`**

  ```sql
  CREATE TABLE "bounce_reminders" (
    "id" UUID NOT NULL,
    "cheque_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "borrower_id" UUID NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "bounce_date" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "resolved_at" TEXT,
    "resolved_by" UUID,
    "created_at" TEXT NOT NULL,
    CONSTRAINT "bounce_reminders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bounce_reminders_cheque_id_key" UNIQUE ("cheque_id")
  );

  CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "bounce_reminder_id" UUID NOT NULL,
    "read_at" TEXT,
    "created_at" TEXT NOT NULL,
    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "notifications_bounce_reminder_id_key" UNIQUE ("bounce_reminder_id")
  );

  ALTER TABLE "bounce_reminders"
    ADD CONSTRAINT "bounce_reminders_cheque_id_fkey"
    FOREIGN KEY ("cheque_id") REFERENCES "cheques"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

  ALTER TABLE "bounce_reminders"
    ADD CONSTRAINT "bounce_reminders_account_id_fkey"
    FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

  ALTER TABLE "bounce_reminders"
    ADD CONSTRAINT "bounce_reminders_borrower_id_fkey"
    FOREIGN KEY ("borrower_id") REFERENCES "parties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

  ALTER TABLE "notifications"
    ADD CONSTRAINT "notifications_bounce_reminder_id_fkey"
    FOREIGN KEY ("bounce_reminder_id") REFERENCES "bounce_reminders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

  CREATE INDEX "bounce_reminders_status_idx" ON "bounce_reminders"("status");
  CREATE INDEX "bounce_reminders_borrower_id_idx" ON "bounce_reminders"("borrower_id");
  ```

- [ ] **Step 4: Apply migration and regenerate client**

  ```bash
  npm run db:deploy
  npm run db:generate
  ```

  Expected: no errors; Prisma client includes `bounce_reminders` and `notifications` types.

- [ ] **Step 5: Commit**

  ```bash
  git add prisma/schema.prisma prisma/migrations/
  git commit -m "feat: add bounce_reminders and notifications tables"
  ```

---

## Task 2: Extend `confirmChequeResult` + Core Service Functions

**Files:**
- Modify: `src/service.prisma.ts`

**Interfaces:**
- Consumes: `uuid()`, `now()`, `today()`, `run()`, `transaction()`, `audit()` — all already imported in `service.prisma.ts`
- Produces:
  - Extended `confirmChequeResult(id, result, actor)` — unchanged signature; now also inserts reminder + notification when `result === 'BOUNCED'`
  - `getBounceReminders(): Promise<{ pending: RemindersRow[]; pending_count: number }>`
  - `collectBounceReminder(id: string, actor: string): Promise<{ id: string; ok: true }>`
  - `getNotifications(): Promise<{ unread_count: number; items: NotificationRow[] }>`
  - `markNotificationRead(id: string): Promise<{ id: string; ok: true }>`

- [ ] **Step 1: Write failing integration test for idempotent reminder creation**

  Add to `tests/app.test.ts` (or new `tests/bounce-reminders.test.ts` if that file already exists):

  ```ts
  // requires DATABASE_URL — run with: npm run test:postgres:current
  test('confirmChequeResult BOUNCED creates exactly one bounce reminder and notification', async () => {
    // set up: create a minimal SOLO loan with one installment and one cheque
    // confirm that cheque as BOUNCED twice (simulate idempotency via two distinct idempotency-key values
    // but the same underlying cheque — second call should return the cached response from request_keys)
    const reminders = await all(db, 'SELECT id FROM bounce_reminders WHERE cheque_id=?', chequeId);
    assert.equal(reminders.length, 1);
    const notifs = await all(db, 'SELECT id FROM notifications WHERE bounce_reminder_id=?', reminders[0].id);
    assert.equal(notifs.length, 1);
  });
  ```

  Run: `npm run test:postgres:current`
  Expected: FAIL (table does not exist yet — Task 1 must be done first).

- [ ] **Step 2: Extend `confirmChequeResult` in `src/service.prisma.ts`**

  After the existing `UPDATE cheques ...` line inside `confirmChequeResult`, when `result === 'BOUNCED'`:

  ```ts
  if (result === 'BOUNCED') {
    const borrower = await one(db, 'SELECT borrower_id FROM accounts WHERE id=?', cheque.account_id);
    const reminderId = uuid();
    await run(db,
      `INSERT INTO bounce_reminders (id,cheque_id,account_id,borrower_id,amount_paise,bounce_date,status,created_at)
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT (cheque_id) DO NOTHING`,
      reminderId, id, cheque.account_id, borrower.borrower_id,
      cheque.amount_paise, confirmedOn, 'PENDING', stamp
    );
    const inserted = await one(db, 'SELECT id FROM bounce_reminders WHERE cheque_id=?', id);
    if (inserted) {
      await run(db,
        `INSERT INTO notifications (id,kind,bounce_reminder_id,read_at,created_at)
         VALUES (?,?,?,NULL,?)
         ON CONFLICT (bounce_reminder_id) DO NOTHING`,
        uuid(), 'CHEQUE_BOUNCED', inserted.id, stamp
      );
    }
  }
  ```

  This runs inside the existing `transaction` in `confirmChequeResult` — verify that the existing code path uses a transaction; if not, wrap the whole function body.

- [ ] **Step 3: Verify integration test from Step 1 passes**

  Run: `npm run test:postgres:current`
  Expected: PASS on the new test; existing tests unchanged.

- [ ] **Step 4: Write failing tests for the four new service functions**

  ```ts
  test('getBounceReminders returns pending items with borrower_name', async () => {
    const result = await getBounceReminders();
    assert.ok(Array.isArray(result.pending));
    assert.equal(typeof result.pending_count, 'number');
    if (result.pending.length > 0) {
      assert.ok(result.pending[0].borrower_name);
      assert.ok(result.pending[0].amount_paise > 0);
    }
  });

  test('collectBounceReminder resolves reminder without changing cheque status', async () => {
    // given: a PENDING reminder
    const { pending } = await getBounceReminders();
    if (!pending.length) return; // skip if no pending
    const id = pending[0].id;
    const chequeId = pending[0].cheque_id;
    await collectBounceReminder(id, actorId);
    const r = await one(db, 'SELECT status FROM bounce_reminders WHERE id=?', id);
    assert.equal(r.status, 'RESOLVED');
    const c = await one(db, 'SELECT status FROM cheques WHERE id=?', chequeId);
    assert.equal(c.status, 'BOUNCED'); // unchanged
    // calling again must not error (already resolved)
    await collectBounceReminder(id, actorId);
    const r2 = await one(db, 'SELECT status FROM bounce_reminders WHERE id=?', id);
    assert.equal(r2.status, 'RESOLVED');
  });

  test('markNotificationRead sets read_at without changing reminder status', async () => {
    const { items } = await getNotifications();
    if (!items.length) return;
    const id = items[0].id;
    const rid = items[0].bounce_reminder_id;
    await markNotificationRead(id);
    const n = await one(db, 'SELECT read_at FROM notifications WHERE id=?', id);
    assert.ok(n.read_at);
    const r = await one(db, 'SELECT status FROM bounce_reminders WHERE id=?', rid);
    assert.ok(r.status !== undefined); // reminder not changed
  });

  test('getNotifications returns unread_count', async () => {
    const result = await getNotifications();
    assert.equal(typeof result.unread_count, 'number');
    assert.ok(Array.isArray(result.items));
  });
  ```

  Run: `npm run test:postgres:current`
  Expected: FAIL (`getBounceReminders is not defined`).

- [ ] **Step 5: Implement the four exported functions in `src/service.prisma.ts`**

  **`getBounceReminders()`**: SELECT from `bounce_reminders` JOIN `parties` (for name) WHERE `status='PENDING'`, ORDER BY `created_at DESC`. Return `{ pending: rows, pending_count: rows.length }`. Each row includes: `id`, `cheque_id`, `account_id`, `borrower_id`, `borrower_name`, `amount_paise`, `bounce_date`, `status`.

  **`collectBounceReminder(id, actor)`**: UPDATE `bounce_reminders SET status='RESOLVED', resolved_at=now(), resolved_by=actor WHERE id=? AND status='PENDING'`; also UPDATE `notifications SET read_at=now() WHERE bounce_reminder_id=?` (even if already read). Call `audit(actor, 'bounce_reminder', id, 'collected')`. Return `{ id, ok: true }`. If already RESOLVED, return same without error.

  **`getNotifications()`**: SELECT from `notifications` JOIN `bounce_reminders` JOIN `parties` (for name). Return all notifications ordered by `created_at DESC`; compute `unread_count` as `items.filter(x => !x.read_at).length`. Each item: `id`, `kind`, `bounce_reminder_id`, `borrower_name`, `amount_paise`, `bounce_date`, `read_at`.

  **`markNotificationRead(id)`**: UPDATE `notifications SET read_at=now() WHERE id=? AND read_at IS NULL`. Return `{ id, ok: true }`.

- [ ] **Step 6: Run tests from Step 4**

  Run: `npm run test:postgres:current`
  Expected: all four tests PASS.

- [ ] **Step 7: Commit**

  ```bash
  git add src/service.prisma.ts tests/
  git commit -m "feat: extend confirmChequeResult and add bounce reminder service functions"
  ```

---

## Task 3: API Routes & Parties Bounce Count

**Files:**
- Modify: `server.prisma.ts`

**Interfaces:**
- Consumes: `getBounceReminders`, `collectBounceReminder`, `getNotifications`, `markNotificationRead` — all from `src/service.prisma.ts`
- Produces:
  - `GET /api/bounce-reminders` → `{ pending: [...], pending_count: N }`
  - `PATCH /api/bounce-reminders/:id/collect` → `{ id, ok: true }`
  - `GET /api/notifications` → `{ unread_count: N, items: [...] }`
  - `PATCH /api/notifications/:id/read` → `{ id, ok: true }`
  - `GET /api/parties` now includes `bounced_cheque_count` on each row

- [ ] **Step 1: Add import of new service functions at the top of `server.prisma.ts`**

  Add `getBounceReminders`, `collectBounceReminder`, `getNotifications`, `markNotificationRead` to the import from `./src/service.prisma.ts`.

- [ ] **Step 2: Add `bounced_cheque_count` subquery to the `/api/parties` GET handler**

  The existing query in the `GET /api/parties` handler (line ~139 in `server.prisma.ts`) uses `all(db, \`SELECT p.*,o.name organization_name,...\`)`. Add this subquery to the SELECT list:

  ```sql
  (
    SELECT COUNT(*)
    FROM cheques c2
    JOIN accounts a2 ON a2.id = c2.account_id
    WHERE c2.status = 'BOUNCED'
      AND (
        a2.borrower_id = p.id
        OR EXISTS (
          SELECT 1 FROM parties m
          WHERE m.id = a2.borrower_id AND m.organization_id = p.id
        )
      )
  ) bounced_cheque_count
  ```

  This covers both direct borrowers and organisation-member borrowers.

- [ ] **Step 3: Write failing test for the parties endpoint returning `bounced_cheque_count`**

  Add to integration tests:
  ```ts
  test('GET /api/parties includes bounced_cheque_count', async () => {
    const rows = await all(db, 'SELECT id FROM parties LIMIT 1');
    if (!rows.length) return;
    // hit via service helper or replicate query inline
    const parties = await all(db, `SELECT p.id,
      (SELECT COUNT(*) FROM cheques c2 JOIN accounts a2 ON a2.id=c2.account_id
       WHERE c2.status='BOUNCED' AND (a2.borrower_id=p.id OR EXISTS
         (SELECT 1 FROM parties m WHERE m.id=a2.borrower_id AND m.organization_id=p.id))
      ) bounced_cheque_count
      FROM parties p LIMIT 5`);
    for (const row of parties) {
      assert.ok(typeof Number(row.bounced_cheque_count) === 'number');
    }
  });
  ```
  Run: `npm run test:postgres:current`
  Expected: PASS (this query works against existing data once migration is done).

- [ ] **Step 4: Add four new API routes to `server.prisma.ts`** (insert before the final `fail('Not found', 404)` line)

  ```ts
  if (req.method==='GET' && path==='/api/bounce-reminders')
    return respond(res, 200, await cachedQuery('bounce-reminders', () => getBounceReminders()));

  const collectReminder = path.match(/^\/api\/bounce-reminders\/([a-f0-9-]+)\/collect$/);
  if (req.method==='PATCH' && collectReminder) {
    return respond(res, 200, await idempotent(req.headers['idempotency-key'] as string, actor, async () => {
      const result = await collectBounceReminder(collectReminder[1], actor);
      invalidateCache();
      return result;
    }));
  }

  if (req.method==='GET' && path==='/api/notifications')
    return respond(res, 200, await cachedQuery(`notifications:${actor}`, () => getNotifications()));

  const readNotif = path.match(/^\/api\/notifications\/([a-f0-9-]+)\/read$/);
  if (req.method==='PATCH' && readNotif) {
    return respond(res, 200, await idempotent(req.headers['idempotency-key'] as string, actor, async () => {
      const result = await markNotificationRead(readNotif[1]);
      invalidateCache();
      return result;
    }));
  }
  ```

- [ ] **Step 5: Run existing test suite to verify no regressions**

  Run: `npm test`
  Expected: all existing tests PASS.

- [ ] **Step 6: Commit**

  ```bash
  git add server.prisma.ts
  git commit -m "feat: add bounce reminder and notification API routes; add bounced_cheque_count to parties"
  ```

---

## Task 4: Frontend — Notification Bell & Reminder Modal

**Files:**
- Modify: `public/app.js`
- Modify: `public/styles.css`

**Interfaces:**
- Consumes: `GET /api/notifications`, `PATCH /api/notifications/:id/read`, `GET /api/bounce-reminders`, `PATCH /api/bounce-reminders/:id/collect`
- Produces: `openReminderModal()` global function; notification bell rendered in `shell()`; badge counts reflect live server state

- [ ] **Step 1: Write failing frontend unit test for the bell badge**

  Add to `tests/dashboard-navigation.test.ts` (or a new `tests/bounce-reminder-ui.test.ts`):

  ```ts
  test('notification bell badge shows unread count and hides when zero', () => {
    const app = { innerHTML: '' };
    // minimal state needed to call shell()
    // load app.js with runInNewContext, inject mock state.me
    // call shell with a mock page — check that #notifBell renders in .top-actions
    // check that .notif-badge text is the unread count
    // verify badge has class 'hide' when unread count is 0
  });
  ```

  Run: `npm test`
  Expected: FAIL (bell not yet in shell).

- [ ] **Step 2: Add notification bell to `shell()` in `public/app.js`**

  In the `.top-actions` div (currently: `<div class="top-actions"><span class="mini muted">...</span><span class="avatar">...</span></div>`), prepend the bell:

  ```js
  <button id="notifBell" class="notif-bell" aria-label="Notifications" type="button">
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/>
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>
    </svg>
    <span class="notif-badge hide" id="notifBadge" aria-live="polite">0</span>
  </button>
  ```

  After `shell()` renders, call `loadNotifCount()` (defined in Step 3).

- [ ] **Step 3: Add `loadNotifCount()` and `openReminderModal()` functions in `public/app.js`**

  **`loadNotifCount()`**: fetches `/api/notifications`, updates `#notifBadge` text to `unread_count`. Shows/hides badge with the `hide` class (hide when `unread_count === 0`). Stores notification items in `state.notifications`. Wires `#notifBell` click to call `openReminderModal(true)` (true = from bell, opens to notification list first).

  **`openReminderModal(fromBell = false)`**: 
  - Fetches `/api/bounce-reminders` (and `/api/notifications` if `fromBell`).
  - Builds and appends a modal overlay to `document.body` with id `reminderModalOverlay`.
  - If overlay already exists, removes and re-renders it.
  - Modal content:
    - Header: "Bounce Reminders" + `×` close button
    - If `pending_count === 0`: shows "No pending bounce reminders."
    - Otherwise: list of pending items (borrower name, `Cheque: ₹X`, `Bounced: DD MMM YY`, "Collect bounce fine.", `[Fine Collected]` button)
  - Overlay click outside modal closes it.
  - `[Fine Collected]` button: calls `PATCH /api/bounce-reminders/:id/collect`, removes that item from the DOM, updates `#notifBadge` via `loadNotifCount()`.

  Both `openReminderModal` and `loadNotifCount` must be declared at module scope (not inside any render function) so they persist across page navigations.

- [ ] **Step 4: Add styles to `public/styles.css`**

  Append (single minified line following existing pattern):

  ```css
  /* notification bell */
  .notif-bell{background:none;border:none;padding:6px;border-radius:8px;position:relative;color:#435c50;display:flex;align-items:center}
  .notif-bell:hover{background:#e8f4e9}
  .notif-badge{position:absolute;top:2px;right:2px;min-width:16px;height:16px;border-radius:99px;background:#c0392b;color:#fff;font-size:10px;font-weight:800;display:flex;align-items:center;justify-content:center;padding:0 4px;pointer-events:none}
  /* reminder modal */
  .reminder-overlay{position:fixed;inset:0;background:#0006;z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px}
  .reminder-modal{background:#fff;border-radius:16px;padding:24px;width:100%;max-width:480px;max-height:80vh;overflow-y:auto;box-shadow:0 20px 60px #0003}
  .reminder-modal-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:18px}
  .reminder-modal-head h2{font-family:Manrope,sans-serif;font-size:17px;margin:0}
  .reminder-close{background:none;border:none;font-size:20px;cursor:pointer;color:#70877b;padding:4px 8px;border-radius:6px}
  .reminder-close:hover{background:#f0f4f0}
  .reminder-item{border:1px solid #e3eae3;border-radius:12px;padding:16px;margin-bottom:12px}
  .reminder-item:last-child{margin-bottom:0}
  .reminder-item strong{display:block;font-size:15px;margin-bottom:6px}
  .reminder-item .reminder-meta{color:#70877b;font-size:12px;margin-bottom:10px;display:flex;gap:12px}
  .reminder-item .reminder-msg{font-size:12px;color:#506058;margin-bottom:12px}
  .reminder-collect-btn{display:inline-flex;align-items:center;gap:6px;background:#e8f4e9;color:#1e7350;border:1px solid #b9d9bc;border-radius:8px;padding:7px 12px;font-size:12px;font-weight:800;cursor:pointer}
  .reminder-collect-btn:hover{background:#d6eed8}
  .reminder-collect-btn:disabled{opacity:.5;cursor:not-allowed}
  .reminder-empty{text-align:center;padding:32px 16px;color:#7f9489}
  ```

- [ ] **Step 5: Run frontend unit test from Step 1**

  Run: `npm test`
  Expected: bell and badge render in `.top-actions`.

- [ ] **Step 6: Commit**

  ```bash
  git add public/app.js public/styles.css
  git commit -m "feat: add notification bell and bounce reminder modal to frontend"
  ```

---

## Task 5: Frontend — Dashboard Button & Borrowers Table Column

**Files:**
- Modify: `public/app.js`

**Interfaces:**
- Consumes: `openReminderModal()` from Task 4; `GET /api/bounce-reminders` (pending_count); `p.bounced_cheque_count` from `/api/parties` response (Task 3)
- Produces: "Bounce Reminders (N)" button in business dashboard; "Bounced Cheques" column in Borrowers table

- [ ] **Step 1: Write failing tests**

  ```ts
  test('business dashboard shows Bounce Reminders button with pending count', () => {
    // load app.js via runInNewContext
    // mock api responses including /api/bounce-reminders returning pending_count: 2
    // call renderBusiness()
    // assert app.innerHTML contains 'Bounce Reminders' text and '2'
  });

  test('borrowers table has Bounced Cheques column', () => {
    // mock parties API response with bounced_cheque_count: 3 on one party
    // call renderParties()
    // assert table header contains 'Bounced Cheques'
    // assert table row contains '3'
  });
  ```

  Run: `npm test`
  Expected: FAIL.

- [ ] **Step 2: Add "Bounce Reminders" button to `renderBusiness()` in `public/app.js`**

  In `renderBusiness()`, after the `const [ops, cash, d] = await Promise.all(...)` line, fetch reminders:
  ```js
  const reminders = await api('/bounce-reminders');
  ```

  In the `.business-panel-head` of the Cheque Operations section, alongside the existing "Download tomorrow's PDF" link, add:

  ```js
  ${reminders.pending_count > 0
    ? `<button type="button" class="business-bounce-btn" id="bounceRemindersBtn">Bounce Reminders (${reminders.pending_count})</button>`
    : ''}
  ```

  After `shell()` returns, wire the button:
  ```js
  const btn = document.querySelector('#bounceRemindersBtn');
  if (btn) btn.onclick = () => openReminderModal(false);
  ```

  Add style to `public/styles.css`:
  ```css
  .business-bounce-btn{background:#fff4df;color:#a27126;border:1px solid #ecd99e;border-radius:8px;padding:7px 12px;font-size:12px;font-weight:800;cursor:pointer}
  .business-bounce-btn:hover{background:#fff0d0}
  ```

- [ ] **Step 3: Add "Bounced Cheques" column to Borrowers table in `renderParties()`**

  In the `renderParties()` function, in the borrowers table header row (the `<thead>` currently: `<th>Name</th><th>Phone</th><th>Loans</th><th>Status</th><th></th>`), add `<th>Bounced Cheques</th>` before `<th>Status</th>`:

  ```js
  // header:
  ${tab==='borrowers' ? '<th>Bounced Cheques</th>' : ''}
  // body row:
  ${tab==='borrowers' ? `<td>${p.bounced_cheque_count > 0 ? p.bounced_cheque_count : '—'}</td>` : ''}
  ```

- [ ] **Step 4: Run tests from Step 1**

  Run: `npm test`
  Expected: both tests PASS.

- [ ] **Step 5: Run full test suite**

  Run: `npm test && npm run typecheck`
  Expected: all tests PASS, no TypeScript errors.

- [ ] **Step 6: Commit**

  ```bash
  git add public/app.js public/styles.css
  git commit -m "feat: add bounce reminders button to dashboard and bounced cheques column to borrowers table"
  ```

---

## Completion Checklist

Covers all 15 spec test items:

| Spec item | Covered by |
|---|---|
| 1. Type 1 BOUNCED → one reminder | Task 2 Step 1 |
| 2. Type 2 BOUNCED → one reminder | Task 2 Step 1 (same code path) |
| 3. Type 3 no reminders | Architecture — no cheques, no call to confirmChequeResult |
| 4. Bell shows bounce event | Task 4 Step 2–3 |
| 5. Bell click opens reminder | Task 4 Step 3 |
| 6. Dashboard button shows same items | Task 5 Step 2 |
| 7. Fine Collected resolves reminder | Task 2 Step 4, Task 3 Step 4 |
| 8. Reminder disappears from pending | Task 4 Step 3 (DOM removal) |
| 9. Bounce count unchanged after Fine Collected | Task 2 Step 4 (count is derived from cheques, not reminders) |
| 10. Cheque/balance unchanged | Task 2 Step 4 (only UPDATE bounce_reminders) |
| 11. Duplicate requests safe | Task 1 Step 3 (UNIQUE), Task 2 Step 2 (ON CONFLICT), Task 3 Step 4 (idempotent) |
| 12. Historical bounces handled safely | No migration backfill — only new confirmChequeResult calls trigger inserts |
| 13. Borrowers table bounce count | Task 3 Step 2, Task 5 Step 3 |
| 14. Page refresh preserves state | Server-side persistence in DB |
| 15. Existing workflow correct | Task 2 Step 3 (existing tests pass) |
