import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, one, all, transaction } from '../src/prisma-db.ts';
import { uuid, now, today, shiftDate, createAccount, confirmChequeResult, confirmChequeResults, resetChequeResult, setInstallmentDecision, undoInstallmentPassed, savePartPayments, completeIfSettled } from '../src/service.prisma.ts';
import { externalManagerRules } from '../src/external-managers.ts';

// A loan completes by itself once nothing is left to collect, whichever way the last money came in; undo reopens it.
test('loans complete when the last installment is paid, and reopen when that is undone', async () => {
  const actor = uuid(), borrower = uuid(), day = today(), start = shiftDate(day, -7);
  const [ganesh] = externalManagerRules().map(rule => rule.id);
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', actor, 'auto-complete-' + actor, 'test-only', now());
      if (!await one(db, 'SELECT id FROM parties WHERE is_owner=true'))
        await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', uuid(), 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Auto Borrower', 'PERSON', 'BORROWER', '', '', now());
      if (!await one(db, 'SELECT id FROM parties WHERE id=?', ganesh))
        await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', ganesh, 'Ganesh', 'PERSON', 'MANAGER,INVESTOR', '', '', now());
      const status = async (id: string) => (await one(db, 'SELECT status FROM accounts WHERE id=?', id)).status;
      const solo = () => createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '3000', rate: '10', agreementDate: start, basis: 'FACE_SHARE', partners: [], ownerCashSource: 'OUTSIDE', schedule: { mode: 'COUNT', count: 3, firstDate: start, intervalDays: 7 } }, actor);
      const chequesOf = (id: string) => all(db, 'SELECT c.id,c.installment_id FROM cheques c JOIN installments i ON i.id=c.installment_id WHERE c.account_id=? ORDER BY i.sequence_no', id);

      // Passed one by one: Active until the last, then Completed; Undo Passed reopens
      const a = await solo(); const ca = await chequesOf(a.id);
      await confirmChequeResult(ca[0].id, 'PASSED', actor);
      await confirmChequeResult(ca[1].id, 'PASSED', actor);
      assert.equal(await status(a.id), 'ACTIVE');
      await confirmChequeResult(ca[2].id, 'PASSED', actor);
      assert.equal(await status(a.id), 'COMPLETED', 'last installment paid');
      await resetChequeResult(ca[2].id, actor);
      assert.equal(await status(a.id), 'ACTIVE', 'undo reopens');

      // Bulk Passed, and part payments finishing the last installment
      const b = await solo(); const cb = await chequesOf(b.id);
      await confirmChequeResults([cb[0].id, cb[1].id], 'PASSED', actor);
      assert.equal(await status(b.id), 'ACTIVE');
      await savePartPayments(cb[2].installment_id, [{ receivedDate: day, amount: '400' }], actor);
      assert.equal(await status(b.id), 'ACTIVE', 'part paid: still owed');
      await savePartPayments(cb[2].installment_id, [{ receivedDate: day, amount: '400' }, { receivedDate: day, amount: '600' }], actor);
      assert.equal(await status(b.id), 'COMPLETED', 'paid in parts');

      // Bounced is not paid; its new date passing is
      const c = await solo(); const cc = await chequesOf(c.id);
      await confirmChequeResults([cc[1].id, cc[2].id], 'PASSED', actor);
      await confirmChequeResult(cc[0].id, 'BOUNCED', actor);
      assert.equal(await status(c.id), 'ACTIVE', 'bounced: still owed');

      // Through: Passed + Cancelled covers everything → Completed; undoing the Cancel reopens
      const t = await createAccount({ type: 'EXTERNAL', managerId: ganesh, face: '2000', rate: '10', agreementDate: start, basis: 'FACE_SHARE', partners: [], schedule: { mode: 'COUNT', count: 2, firstDate: start, intervalDays: 7 } }, actor);
      const ti = await all(db, 'SELECT id FROM installments WHERE account_id=? ORDER BY sequence_no', t.id);
      await setInstallmentDecision(ti[0].id, 'PASSED', actor);
      assert.equal(await status(t.id), 'ACTIVE');
      await setInstallmentDecision(ti[1].id, 'CANCELLED', actor);
      assert.equal(await status(t.id), 'COMPLETED', 'nothing left to collect');
      await setInstallmentDecision(ti[1].id, 'OPEN', actor);
      assert.equal(await status(t.id), 'ACTIVE', 'undoing the cancel reopens the loan');

      // Through: Undo Passed reverses the payment (and its cash), the amount is owed again, a completed loan reopens
      const owed = async (id: string) => Number((await one(db, 'SELECT COALESCE(SUM(CASE WHEN reversal_of IS NULL THEN amount_paise ELSE -amount_paise END),0) n FROM receipts WHERE installment_id=?', id)).n);
      await setInstallmentDecision(ti[1].id, 'PASSED', actor);
      assert.equal(await status(t.id), 'COMPLETED', 'both passed');
      await undoInstallmentPassed(ti[1].id, actor);
      assert.equal(await owed(ti[1].id), 0, 'payment reversed');
      assert.equal(await status(t.id), 'ACTIVE', 'undo Passed reopens the loan');
      await assert.rejects(undoInstallmentPassed(ti[1].id, actor), /Nothing was marked Passed/);
      await setInstallmentDecision(ti[1].id, 'PASSED', actor);
      assert.equal(await status(t.id), 'COMPLETED', 'can be passed again after the undo');
      await assert.rejects(undoInstallmentPassed(ca[0].installment_id, actor), /Undo the cheque result/);

      // A loan set Defaulted by hand is never completed automatically
      await run(db, "UPDATE accounts SET status='DEFAULTED' WHERE id=?", c.id);
      assert.equal(await completeIfSettled(c.id, actor), false);

      throw new Error('ROLLBACK_CHECK');
    }, 120000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', actor), undefined, 'rolled back');
  await db.$disconnect();
});
