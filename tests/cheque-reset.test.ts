import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one, all } from '../src/prisma-db.ts';
import { uuid, now, today, shiftDate, createAccount, confirmChequeResult, resetChequeResult, getBounceReminders, getNotifications } from '../src/service.prisma.ts';

// Everything below rolls back. Reuses the real owner party when one exists (parties_single_owner).
test('undo a Passed or Bounced cheque result', async () => {
  const actor = uuid(), borrower = uuid(), day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', actor, 'cheque-reset-' + actor, 'test-only', now());
      if (!await one(db, 'SELECT id FROM parties WHERE is_owner=true'))
        await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', uuid(), 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Reset Borrower', 'PERSON', 'BORROWER', '', '', now());
      const loan = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '100000', rate: '10', agreementDate: day, basis: 'FACE_SHARE', partners: [], ownerCashSource: 'OUTSIDE', schedule: { mode: 'COUNT', count: 2, firstDate: shiftDate(day, -7), intervalDays: 7 } }, actor);
      const [first, second] = await all(db, 'SELECT c.id,c.installment_id FROM cheques c JOIN installments i ON i.id=c.installment_id WHERE c.account_id=? ORDER BY i.sequence_no', loan.id);
      const paid = async (installmentId: string) => Number((await one(db, 'SELECT COALESCE(SUM(CASE WHEN reversal_of IS NULL THEN amount_paise ELSE -amount_paise END),0) total FROM receipts WHERE installment_id=?', installmentId)).total);

      await assert.rejects(resetChequeResult(first.id, actor), /no result to undo/);

      // Passed by mistake → payment reversed, cheque back to pending, can be confirmed again
      await confirmChequeResult(first.id, 'PASSED', actor);
      assert.ok(await paid(first.installment_id) > 0);
      await resetChequeResult(first.id, actor);
      const reset = await one(db, 'SELECT status,receipt_id,result_confirmed_on FROM cheques WHERE id=?', first.id);
      assert.deepEqual([reset.status, reset.receipt_id, reset.result_confirmed_on], ['PENDING', null, null]);
      assert.equal(await paid(first.installment_id), 0, 'payment reversed');
      await confirmChequeResult(first.id, 'PASSED', actor);
      assert.ok(await paid(first.installment_id) > 0, 'can be passed again');

      // Bounced by mistake → reminder and bell item gone; bouncing again reopens them
      await confirmChequeResult(second.id, 'BOUNCED', actor);
      const reminderFor = async () => (await getBounceReminders()).pending.find((r: any) => r.cheque_id === second.id);
      const bellFor = async () => (await getNotifications()).items.find((n: any) => n.bounce_reminder_id === (r?.id));
      let r: any = await reminderFor();
      assert.ok(r, 'bounce creates a reminder');
      await resetChequeResult(second.id, actor);
      assert.equal(await reminderFor(), undefined, 'reminder removed from pending');
      assert.equal(await bellFor(), undefined, 'bell item hidden');
      assert.equal((await one(db, 'SELECT status FROM cheques WHERE id=?', second.id)).status, 'PENDING');
      await confirmChequeResult(second.id, 'BOUNCED', actor);
      r = await reminderFor();
      assert.ok(r, 'bouncing again reopens the reminder');
      assert.equal((await bellFor())?.read_at, null, 'bell item unread again');

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', actor), undefined, 'rolled back');
  await db.$disconnect();
});
