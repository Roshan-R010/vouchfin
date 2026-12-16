import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one, all } from '../src/prisma-db.ts';
import { uuid, now, today, shiftDate, createAccount, confirmChequeResult, resetChequeResult, setInstallmentDate, setInstallmentDecision, markChequeLate, accountView, addRedeposit, savePartPayments, chequeList } from '../src/service.prisma.ts';

// Rules the loan page shows must also hold in the server. Everything below rolls back.
test('server enforces the loan-page rules for dates, Through decisions and Late cheques', async () => {
  const actor = uuid(), borrower = uuid(), manager = uuid(), day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', actor, 'rules-' + actor, 'test-only', now());
      if (!await one(db, 'SELECT id FROM parties WHERE is_owner=true'))
        await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', uuid(), 'Owner', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Rules Borrower', 'PERSON', 'BORROWER', '', '', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', manager, 'Rules Agent', 'PERSON', 'INVESTOR', '', '', now());
      const loan = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '20000', rate: '10', agreementDate: shiftDate(day, -7), basis: 'FACE_SHARE', partners: [], ownerCashSource: 'OUTSIDE', schedule: { mode: 'COUNT', count: 2, firstDate: shiftDate(day, -7), intervalDays: 7 } }, actor);
      const [c1, c2] = await all(db, 'SELECT c.id,c.installment_id FROM cheques c JOIN installments i ON i.id=c.installment_id WHERE c.account_id=? ORDER BY i.sequence_no', loan.id);

      // Late with no date yet: locked until it gets a new date
      const due1 = (await one(db, 'SELECT due_date FROM installments WHERE id=?', c1.installment_id)).due_date;
      await markChequeLate(c1.id, actor);
      await assert.rejects(markChequeLate(c1.id, actor), /already marked Late/);
      await assert.rejects(confirmChequeResult(c1.id, 'PASSED', actor), /Add a new date/);
      await assert.rejects(setInstallmentDate(c1.installment_id, shiftDate(day, 3), actor), /Add a new date/);
      await assert.rejects(savePartPayments(c1.installment_id, [{ receivedDate: day, amount: '100' }], actor), /Add a new date/);
      assert.ok((await chequeList('followup')).rows.some((r: any) => r.id === c1.id), 'late cheque with no date is in follow-up');

      // New date: a second cheque for the same installment; the late one is a reference
      await assert.rejects(addRedeposit(c1.id, due1, actor), /must be after/);
      const next = await addRedeposit(c1.id, shiftDate(day, 3), actor);
      assert.ok(!(await chequeList('followup')).rows.some((r: any) => r.id === c1.id), 'once it has a new date it leaves follow-up');
      let view = await accountView(loan.id);
      assert.equal(view.installments.length, 2, 'still one row per installment, no duplicates');
      let row = view.installments.find((i: any) => i.id === c1.installment_id);
      assert.deepEqual([row.cheque_id, row.cheque_status, row.cheque_date, row.earlier_cheques.map((c: any) => c.id)], [next.id, 'PENDING', shiftDate(day, 3), [c1.id]]);
      // moving the new date moves only the new cheque; the agreed due date and the late cheque stay
      await setInstallmentDate(c1.installment_id, shiftDate(day, 5), actor);
      assert.equal((await one(db, 'SELECT scheduled_date FROM cheques WHERE id=?', next.id)).scheduled_date, shiftDate(day, 5));
      assert.equal((await one(db, 'SELECT scheduled_date FROM cheques WHERE id=?', c1.id)).scheduled_date, due1);
      assert.equal((await one(db, 'SELECT due_date FROM installments WHERE id=?', c1.installment_id)).due_date, due1);
      await assert.rejects(setInstallmentDate(c1.installment_id, due1, actor), /must be after/);
      // part payments go on the new cheque; the late one is untouched
      await savePartPayments(c1.installment_id, [{ receivedDate: day, amount: '100' }], actor);
      assert.deepEqual([(await one(db, 'SELECT status FROM cheques WHERE id=?', next.id)).status, (await one(db, 'SELECT status FROM cheques WHERE id=?', c1.id)).status], ['SET_ASIDE', 'LATE']);
      await savePartPayments(c1.installment_id, [], actor);
      assert.equal((await one(db, 'SELECT status FROM cheques WHERE id=?', next.id)).status, 'PENDING');
      await confirmChequeResult(next.id, 'PASSED', actor);
      await assert.rejects(setInstallmentDate(c1.installment_id, shiftDate(day, 6), actor), /already paid/);
      assert.equal((await one(db, 'SELECT status FROM cheques WHERE id=?', c1.id)).status, 'LATE', 'the Late mark stays as history');

      // Undo Late with its new date: the empty new date goes too and the cheque is a normal one again
      const moved = await markChequeLate(c2.id, actor, shiftDate(day, 10));
      await resetChequeResult(c2.id, actor);
      assert.equal(await one(db, 'SELECT id FROM cheques WHERE id=?', moved.newChequeId), undefined, 'empty new date removed');
      assert.equal((await accountView(loan.id)).installments.find((i: any) => i.cheque_id === c2.id).cheque_status, 'PENDING', 'an undone Late is a normal cheque again');

      // Dates cannot move once the loan is not active
      await run(db, "UPDATE accounts SET status='COMPLETED' WHERE id=?", loan.id);
      await assert.rejects(setInstallmentDate(c2.installment_id, shiftDate(day, 3), actor), /not active/);

      // Through: Passed / Cancelled only on an active loan
      if (manager) {
        const through = await createAccount({ type: 'EXTERNAL', managerId: manager, face: '10000', rate: '10', agreementDate: day, basis: 'FACE_SHARE', partners: [], schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 } }, actor);
        const inst = await one(db, 'SELECT id FROM installments WHERE account_id=?', through.id);
        await run(db, "UPDATE accounts SET status='DEFAULTED' WHERE id=?", through.id);
        await assert.rejects(setInstallmentDecision(inst.id, 'PASSED', actor), /not active/);
      }

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', actor), undefined, 'rolled back');
  await db.$disconnect();
});
