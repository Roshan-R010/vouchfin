# Cheque Bounce Reminder & Borrower Bounce Count — Design Spec

**Date:** 2026-11-09  
**Author:** Ayyappan Finance

---

## 1. Purpose

A lightweight operational tool for Ayyappan to track that bounce fines have been collected from borrowers. It is not a financial accounting module — no amounts, fees, or cash entries are created. The only action is acknowledging that the fine was collected outside the system.

A secondary outcome is a historical borrower metric: **Total Bounced Cheques** (the number of distinct confirmed bounce events per borrower), displayed in the Borrowers table.

---

## 2. Scope

**In scope:**
- Two new DB tables: `bounce_reminders` and `notifications`
- Borrower bounce count derived from cheque history
- Notification bell in the top header (unread count badge)
- Bounce Reminders button in the Business Dashboard's Cheque Operations section
- Shared reminder modal (opened from either entry point)
- "Fine Collected" action to resolve a reminder
- "Bounced Cheques" column in the Borrowers table
- New API routes for bounce reminders and notifications

**Out of scope:**
- Fine amounts, penalty tracking, cash entries, revenue recording
- WhatsApp, SMS, email, push notifications
- Credit scoring or risk ratings
- Changes to loan types or the cheque PASSED/BOUNCED workflow
- External loans (Type 3) — no reminders, no cheque workflow there

---

## 3. Data Model

### 3.1 `bounce_reminders` table

| Column | Type | Notes |
|---|---|---|
| `id` | UUID PK | |
| `cheque_id` | UUID UNIQUE FK → cheques | Unique: one reminder per cheque bounce, prevents duplicates |
| `account_id` | UUID FK → accounts | |
| `borrower_id` | UUID FK → parties | The borrower (or organisation) on the loan |
| `amount_paise` | BIGINT | Cheque face amount — for display only, not a fine |
| `bounce_date` | TEXT (ISO date) | Date the bounce was confirmed (`result_confirmed_on`) |
| `status` | TEXT | `PENDING` or `RESOLVED` |
| `resolved_at` | TEXT | ISO timestamp when Fine Collected was clicked; nullable |
| `resolved_by` | UUID FK → users | Actor who resolved; nullable |
| `created_at` | TEXT | ISO timestamp |

Unique constraint on `cheque_id` ensures idempotency.

### 3.2 `notifications` table

| Column | Type | Notes |
|---|---|---|
| `id` | UUID PK | |
| `kind` | TEXT | `CHEQUE_BOUNCED` for V1; extensible |
| `bounce_reminder_id` | UUID FK → bounce_reminders | Link to the underlying reminder |
| `read_at` | TEXT | ISO timestamp when read; nullable |
| `created_at` | TEXT | ISO timestamp |

One notification per bounce reminder. Unique constraint on `bounce_reminder_id`.

### 3.3 Borrower bounce count

Derived on query — no stored counter. Count from `bounce_reminders` grouped by `borrower_id`.

```sql
SELECT borrower_id, COUNT(*) bounce_count
FROM bounce_reminders
GROUP BY borrower_id
```

The `bounce_reminders` table only contains post-feature bounces (see §5 Backfill Policy). Historical bounced cheques that pre-date the feature are counted separately via the cheque table:

```sql
SELECT a.borrower_id, COUNT(*) historical_count
FROM cheques c
JOIN accounts a ON a.id = c.account_id
WHERE c.status = 'BOUNCED'
  AND NOT EXISTS (SELECT 1 FROM bounce_reminders r WHERE r.cheque_id = c.id)
GROUP BY a.borrower_id
```

The displayed count = `bounce_reminders` count + historical cheque count (combined in one query).

---

## 4. State Transitions

### Reminder lifecycle
```
(cheque BOUNCED confirmed) → bounce_reminders row created (PENDING)
                             notifications row created (unread)
  
(Fine Collected clicked)   → status → RESOLVED, resolved_at set
                             notification read_at set automatically

(notification bell click)  → notification read_at set
                             reminder status unchanged (still PENDING until collected)
```

**Key invariants:**
- Fine Collected does NOT change cheque status, installment paid state, or any financial record.
- Reading a notification does NOT resolve the reminder.
- Duplicate API calls to collect/read are safe (already-resolved/read state is returned as 200).

---

## 5. Backfill Policy

**What IS backfilled:**
- The bounce count for borrowers is derived from the `cheques` table (all historical `status='BOUNCED'` records). This requires no migration data change — the count query spans all cheque history.

**What is NOT backfilled:**
- No `bounce_reminders` rows for historical bounced cheques.
- No `notifications` rows for historical bounced cheques.
- Rationale: We have no information about whether historical fines were already collected; creating PENDING reminders would imply money is still owed.

**After deployment:**
- Only NEW bounces (cheques confirmed BOUNCED after migration runs) create reminders and notifications.
- Historical `BOUNCED` cheques that are subsequently viewed, the loan is edited, etc., do NOT trigger reminder creation.
- The trigger is strictly: `confirmChequeResult` called with `result='BOUNCED'`.

---

## 6. API Routes

All write routes use the existing `idempotent()` wrapper and require `x-csrf-token`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/bounce-reminders` | List pending reminders (with borrower, cheque, account details) |
| PATCH | `/api/bounce-reminders/:id/collect` | Mark fine collected → status=RESOLVED |
| GET | `/api/notifications` | List notifications with unread count |
| PATCH | `/api/notifications/:id/read` | Mark a notification read |

**GET `/api/bounce-reminders`** response shape:
```json
{
  "pending": [
    {
      "id": "uuid",
      "cheque_id": "uuid",
      "account_id": "uuid",
      "borrower_name": "ABC Traders",
      "amount_paise": 5000000,
      "bounce_date": "2026-11-09",
      "status": "PENDING"
    }
  ],
  "pending_count": 2
}
```

**GET `/api/notifications`** response shape:
```json
{
  "unread_count": 3,
  "items": [
    {
      "id": "uuid",
      "kind": "CHEQUE_BOUNCED",
      "bounce_reminder_id": "uuid",
      "borrower_name": "ABC Traders",
      "amount_paise": 5000000,
      "bounce_date": "2026-11-09",
      "read_at": null
    }
  ]
}
```

---

## 7. Backend Changes

### `src/service.prisma.ts`

Extend `confirmChequeResult`:
- After updating cheque to `BOUNCED`, within the same transaction:
  - `INSERT INTO bounce_reminders ... ON CONFLICT (cheque_id) DO NOTHING`
  - `INSERT INTO notifications ... ON CONFLICT (bounce_reminder_id) DO NOTHING`
- Fetch `borrower_id` from `accounts` using `cheque.account_id`.

New exported functions:
- `getBounceReminders()` → list with join to parties and accounts
- `collectBounceReminder(id, actor)` → resolve + mark notification read
- `getNotifications()` → list with unread count
- `markNotificationRead(id)` → set read_at

### `/api/parties` query enhancement

The existing query in `server.prisma.ts` that fetches all parties will gain a subquery for `bounced_cheque_count`:

```sql
(
  SELECT COUNT(*)
  FROM cheques c2
  JOIN accounts a2 ON a2.id = c2.account_id
  WHERE c2.status = 'BOUNCED'
    AND (a2.borrower_id = p.id
         OR EXISTS (SELECT 1 FROM parties m WHERE m.id = a2.borrower_id AND m.organization_id = p.id))
) AS bounced_cheque_count
```

This covers both direct borrowers and organisation members.

---

## 8. Frontend Changes

### `public/app.js` — `shell()` function

Add a notification bell button to the existing `.top-actions` div:
```html
<button id="notifBell" class="notif-bell" aria-label="Notifications">
  <svg><!-- bell icon --></svg>
  <span class="notif-badge" id="notifBadge">3</span>
</button>
```

Bell click: fetches `/api/notifications`, renders a small popover listing recent bounce notifications (borrower name, cheque amount, bounce date). Clicking a notification item marks it read and opens the reminder modal.

### `public/app.js` — `renderBusiness()`

Add inside the `.business-operations` section header:
```html
<button id="bounceRemindersBtn" class="business-bounce-btn">
  Bounce Reminders (N)
</button>
```

Hidden when `pending_count === 0`.

### Reminder modal

A `<div class="reminder-modal-overlay">` appended to `<body>`. Dismissed by overlay click or `×` button.

Each pending item shows:
- Borrower name (bold)
- Cheque: ₹X,XX,XXX (muted)
- Bounced: DD MMM YY (muted)
- Reminder: Collect bounce fine.
- `[Fine Collected]` button — on click, calls PATCH, removes item from list, updates badge counts.

Empty state: "No pending bounce reminders."

### `public/app.js` — `renderParties()`

Borrowers tab: add "Bounced Cheques" column to the table, populated from `p.bounced_cheque_count`. Show `—` when 0.

---

## 9. Styling

New styles in `public/styles.css` (or a new `public/notifications.css` referenced from `index.html`):
- `.notif-bell` — icon button, no background
- `.notif-badge` — small red circle, absolute-positioned on bell
- `.reminder-modal-overlay` — fixed full-screen semi-transparent backdrop
- `.reminder-modal` — centered card, max-width 480px
- `.reminder-item` — each reminder row
- `.business-bounce-btn` — small secondary-style button matching existing `.business-older` link style

Follows the existing CSS variable/token system.

---

## 10. Testing Checklist

1. Mark a Type 1 (SOLO) cheque BOUNCED → exactly one `bounce_reminders` row, one `notifications` row.
2. Mark a Type 2 (JOINT) cheque BOUNCED → same.
3. Type 3 (EXTERNAL) loans have no cheques → no reminders possible.
4. Notification bell shows unread count immediately after bounce.
5. Clicking notification marks it read; unread count decreases.
6. Bounce Reminders button in dashboard shows the same pending items.
7. Fine Collected → reminder status becomes RESOLVED; disappears from pending list.
8. Borrower bounce count unchanged after Fine Collected.
9. Cheque status and loan outstanding unchanged by Fine Collected.
10. Duplicate PATCH requests return 200 without double-incrementing or double-resolving.
11. Historical `BOUNCED` cheques have no `bounce_reminders` rows and do not appear in pending list.
12. Historical bounced cheques ARE included in the Borrowers table "Bounced Cheques" count.
13. Borrowers table displays the correct count.
14. Page refresh preserves reminder state (server-side persistence).
15. Existing PASSED/BOUNCED cheque workflow and financial calculations remain correct.

---

## 11. Files Changed

| File | Change |
|---|---|
| `prisma/schema.prisma` | Add `bounce_reminders`, `notifications` models |
| `prisma/migrations/20261109_bounce_reminders/migration.sql` | CREATE TABLE statements + indexes |
| `src/service.prisma.ts` | Extend `confirmChequeResult`; add 4 new exported functions |
| `server.prisma.ts` | Add 4 new API routes; enhance `/api/parties` query |
| `public/app.js` | Notification bell in `shell()`; bounce reminders button + modal; parties table column |
| `public/index.html` | Reference new CSS file (if separate) |
| `public/styles.css` | Notification bell, badge, modal styles |
