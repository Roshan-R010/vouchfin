import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one, all } from '../src/prisma-db.ts';
import {
  uuid, now, today, shiftDate, createAccount,
  confirmChequeResult,
  getBounceReminders, collectBounceReminder,
  getNotifications, markNotificationRead,
} from '../src/service.prisma.ts';

test('confirmChequeResult BOUNCED creates exactly one reminder and notification; idempotent', async () => {
  const owner = uuid(), borrower = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, 'br-test-' + owner.slice(0, 8), 'test-only', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', owner, 'Owner', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Test Borrower', 'PERSON', 'BORROWER', '', '', now());
      const loan = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '5000', rate: '10', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner);
      const [cheque] = await all(db, 'SELECT id FROM cheques WHERE account_id=? ORDER BY created_at LIMIT 1', loan.id);
      // First bounce
      await confirmChequeResult(cheque.id, 'BOUNCED', owner);
      const reminders = await all(db, 'SELECT * FROM bounce_reminders WHERE cheque_id=?', cheque.id);
      assert.equal(reminders.length, 1, 'exactly one reminder created');
      assert.equal(reminders[0].status, 'PENDING');
      assert.equal(reminders[0].borrower_id, borrower);
      const notifs = await all(db, 'SELECT * FROM notifications WHERE bounce_reminder_id=?', reminders[0].id);
      assert.equal(notifs.length, 1, 'exactly one notification created');
      assert.equal(notifs[0].kind, 'CHEQUE_BOUNCED');
      assert.equal(notifs[0].read_at, null);
      // Second attempt must reject (already confirmed)
      await assert.rejects(confirmChequeResult(cheque.id, 'BOUNCED', owner), /already has a confirmed result/);
      // Still only one reminder after rejection
      assert.equal((await all(db, 'SELECT id FROM bounce_reminders WHERE cheque_id=?', cheque.id)).length, 1);
      throw new Error('ROLLBACK_CHECK');
    }, 30000);
  } catch (err: any) { if (err.message !== 'ROLLBACK_CHECK') throw err; }
});

test('getBounceReminders returns pending with borrower_name', async () => {
  const owner = uuid(), borrower = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, 'br2-test-' + owner.slice(0, 8), 'test-only', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', owner, 'Owner2', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'ABC Traders', 'PERSON', 'BORROWER', '', '', now());
      const loan = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '5000', rate: '10', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner);
      const [cheque] = await all(db, 'SELECT id,amount_paise FROM cheques WHERE account_id=?', loan.id);
      await confirmChequeResult(cheque.id, 'BOUNCED', owner);
      const result = await getBounceReminders();
      assert.ok(Array.isArray(result.pending));
      assert.equal(typeof result.pending_count, 'number');
      const mine = result.pending.find((r: any) => r.cheque_id === cheque.id);
      assert.ok(mine, 'reminder is in pending list');
      assert.equal(mine.borrower_name, 'ABC Traders');
      assert.equal(mine.amount_paise, cheque.amount_paise);
      throw new Error('ROLLBACK_CHECK');
    }, 30000);
  } catch (err: any) { if (err.message !== 'ROLLBACK_CHECK') throw err; }
});

test('collectBounceReminder resolves reminder without changing cheque status', async () => {
  const owner = uuid(), borrower = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, 'br3-test-' + owner.slice(0, 8), 'test-only', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', owner, 'Owner3', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'XYZ Finance', 'PERSON', 'BORROWER', '', '', now());
      const loan = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '5000', rate: '10', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner);
      const [cheque] = await all(db, 'SELECT id FROM cheques WHERE account_id=?', loan.id);
      await confirmChequeResult(cheque.id, 'BOUNCED', owner);
      const [reminder] = await all(db, 'SELECT id FROM bounce_reminders WHERE cheque_id=?', cheque.id);
      await collectBounceReminder(reminder.id, owner);
      const r = await one(db, 'SELECT status FROM bounce_reminders WHERE id=?', reminder.id);
      assert.equal(r.status, 'RESOLVED', 'reminder resolved');
      const c = await one(db, 'SELECT status FROM cheques WHERE id=?', cheque.id);
      assert.equal(c.status, 'BOUNCED', 'cheque status unchanged');
      // notification is auto-read when collected
      const n = await one(db, 'SELECT read_at FROM notifications WHERE bounce_reminder_id=?', reminder.id);
      assert.ok(n.read_at, 'notification marked read on collect');
      // second call must not error
      await collectBounceReminder(reminder.id, owner);
      assert.equal((await one(db, 'SELECT status FROM bounce_reminders WHERE id=?', reminder.id)).status, 'RESOLVED');
      throw new Error('ROLLBACK_CHECK');
    }, 30000);
  } catch (err: any) { if (err.message !== 'ROLLBACK_CHECK') throw err; }
});

test('markNotificationRead sets read_at without changing reminder status', async () => {
  const owner = uuid(), borrower = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, 'br4-test-' + owner.slice(0, 8), 'test-only', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', owner, 'Owner4', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Read Test', 'PERSON', 'BORROWER', '', '', now());
      const loan = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '5000', rate: '10', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner);
      const [cheque] = await all(db, 'SELECT id FROM cheques WHERE account_id=?', loan.id);
      await confirmChequeResult(cheque.id, 'BOUNCED', owner);
      const { items } = await getNotifications();
      const mine = items.find((n: any) => {
        return n.bounce_reminder_id && true; // any notification works for this test
      });
      // find the one for our cheque
      const [reminder] = await all(db, 'SELECT id FROM bounce_reminders WHERE cheque_id=?', cheque.id);
      const [notif] = await all(db, 'SELECT id FROM notifications WHERE bounce_reminder_id=?', reminder.id);
      await markNotificationRead(notif.id);
      const n = await one(db, 'SELECT read_at FROM notifications WHERE id=?', notif.id);
      assert.ok(n.read_at, 'read_at is set');
      const r = await one(db, 'SELECT status FROM bounce_reminders WHERE id=?', reminder.id);
      assert.equal(r.status, 'PENDING', 'reminder still PENDING after read');
      throw new Error('ROLLBACK_CHECK');
    }, 30000);
  } catch (err: any) { if (err.message !== 'ROLLBACK_CHECK') throw err; }
});

test('getNotifications returns unread_count', async () => {
  const result = await getNotifications();
  assert.equal(typeof result.unread_count, 'number');
  assert.ok(Array.isArray(result.items));
});
