import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one, all } from '../src/prisma-db.ts';
import { uuid, now, today, shiftDate, createAccount, confirmChequeResult, confirmChequeResults, closeLoan, resetChequeResult, savePartPayments } from '../src/service.prisma.ts';

// Everything below rolls back. Reuses the real owner party when one exists (parties_single_owner).
test('mark several cheques at once, and close a loan paid early', async () => {
  const actor = uuid(), borrower = uuid(), day = today(), start = shiftDate(day, -14);
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', actor, 'bulk-close-' + actor, 'test-only', now());
      if (!await one(db, 'SELECT id FROM parties WHERE is_owner=true'))
        await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', uuid(), 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Bulk Borrower', 'PERSON', 'BORROWER', '', '', now());
      // 6 weekly installments: 3 already due (−14, −7, today), 3 in the future
      const loan = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '60000', rate: '10', agreementDate: start, basis: 'FACE_SHARE', partners: [], ownerCashSource: 'OUTSIDE', schedule: { mode: 'COUNT', count: 6, firstDate: start, intervalDays: 7 } }, actor);
      const cheques = await all(db, 'SELECT c.id,c.installment_id,c.scheduled_date FROM cheques c JOIN installments i ON i.id=c.installment_id WHERE c.account_id=? ORDER BY i.sequence_no', loan.id);
      const status = async (id: string) => (await one(db, 'SELECT status FROM cheques WHERE id=?', id)).status;
      const paid = async () => Number((await one(db, 'SELECT COALESCE(SUM(CASE WHEN reversal_of IS NULL THEN amount_paise ELSE -amount_paise END),0) total FROM receipts WHERE account_id=?', loan.id)).total);

      // Bulk Late with a new date that is not after every cheque date is refused; nothing is changed
      await assert.rejects(confirmChequeResults([cheques[1].id, cheques[4].id], 'LATE', actor, undefined, shiftDate(day, 10)), /must be after/);
      assert.deepEqual([await status(cheques[1].id), await status(cheques[4].id)], ['PENDING', 'PENDING']);
      await assert.rejects(confirmChequeResults([], 'PASSED', actor), /at least one/);
      await assert.rejects(confirmChequeResults([cheques[1].id], 'BOUNCED', actor), /Passed or Late/);
      await assert.rejects(confirmChequeResult(cheques[4].id, 'LATE', actor), /mark the cheque Late/, 'single result route is Passed only');

      // Bulk Passed: one due + one future installment
      const passed = await confirmChequeResults([cheques[0].id, cheques[3].id], 'PASSED', actor);
      assert.equal(passed.count, 2);
      assert.deepEqual([await status(cheques[0].id), await status(cheques[3].id)], ['PASSED', 'PASSED']);
      assert.equal(await paid(), 2000000);

      // Bulk Late with no date on a due one; a cheque that already has a result is refused
      await confirmChequeResults([cheques[1].id], 'LATE', actor);
      assert.equal(await status(cheques[1].id), 'LATE');
      assert.equal(await one(db, 'SELECT id FROM cheques WHERE replaces_cheque_id=?', cheques[1].id), undefined, 'no date yet: no new cheque');
      await assert.rejects(confirmChequeResults([cheques[0].id, cheques[2].id], 'PASSED', actor), /already has a confirmed result/);

      // Part-pay installment 5 (₹2,000 of ₹10,000)
      await savePartPayments(cheques[4].installment_id, [{ receivedDate: day, amount: '2000' }], actor);

      // Close the loan: everything left is paid on the chosen date
      await assert.rejects(closeLoan(loan.id, { receivedDate: shiftDate(day, 1) }, actor), /future/);
      const closed = await closeLoan(loan.id, { receivedDate: day }, actor);
      assert.equal(closed.status, 'COMPLETED');
      assert.equal(closed.installments, 4);
      assert.equal(closed.amount_paise, 6000000 - 2000000 - 200000);
      assert.equal(await paid(), 6000000, 'whole loan amount received');
      assert.equal((await one(db, 'SELECT status FROM accounts WHERE id=?', loan.id)).status, 'COMPLETED');
      assert.deepEqual([await status(cheques[2].id), await status(cheques[5].id)], ['PASSED', 'PASSED'], 'pending cheques passed');
      assert.equal(await status(cheques[4].id), 'SET_ASIDE', 'part-paid installment finished in parts');
      assert.equal(await status(cheques[1].id), 'LATE', 'late cheque stays as the reference');
      const closeDeposit = await one(db, 'SELECT status,scheduled_date,receipt_id FROM cheques WHERE replaces_cheque_id=?', cheques[1].id);
      assert.deepEqual([closeDeposit.status, closeDeposit.scheduled_date, !!closeDeposit.receipt_id], ['PASSED', day, true], 'its payment is a new date, already passed');
      const closeReceipt = await one(db, "SELECT method,received_date FROM receipts WHERE installment_id=? AND reversal_of IS NULL", cheques[5].installment_id);
      assert.deepEqual([closeReceipt.method, closeReceipt.received_date], ['EARLY_CLOSE', day]);
      await assert.rejects(closeLoan(loan.id, { receivedDate: day }, actor), /active loan/);
      await assert.rejects(confirmChequeResult(cheques[2].id, 'PASSED', actor), /not active/);

      // Undoing a payment on the closed loan reopens it: money is owed again
      await resetChequeResult(cheques[5].id, actor);
      assert.equal((await one(db, 'SELECT status FROM accounts WHERE id=?', loan.id)).status, 'ACTIVE', 'undo reopens the loan');
      assert.equal(await paid(), 5000000);

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', actor), undefined, 'rolled back');
  await db.$disconnect();
});
