import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one, all } from '../src/prisma-db.ts';
import { uuid, now, today, shiftDate, createAccount, accountView, recordReceipt, chequeList, savePartPayments, confirmChequeResult, resetChequeResult, setInstallmentDate, setInstallmentDecision, reverseReceipt, addRedeposit } from '../src/service.prisma.ts';

// Requires migration 20261201_cheque_set_aside. Everything below rolls back.
// Reuses the real owner party when one exists (parties_single_owner).
test('part payments: set aside the cheque, edit, limits, leave part mode', async () => {
  const actor = uuid(), borrower = uuid(), manager = uuid(), day = today(), tomorrow = shiftDate(day, 1);
  const previousGanesh = process.env.FINFAM_GANESH_MANAGER_ID;
  process.env.FINFAM_GANESH_MANAGER_ID = manager;
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', actor, 'part-pay-' + actor, 'test-only', now());
      if (!await one(db, 'SELECT id FROM parties WHERE is_owner=true'))
        await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', uuid(), 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Part Borrower', 'PERSON', 'BORROWER', '', '', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', manager, 'Ganesh', 'PERSON', 'MANAGER', '', '', now());

      const loan = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '100000', rate: '10', agreementDate: day, basis: 'FACE_SHARE', partners: [], ownerCashSource: 'OUTSIDE', schedule: { mode: 'COUNT', count: 2, firstDate: day, intervalDays: 7 } }, actor);
      const [c1, c2] = await all(db, 'SELECT c.id,c.installment_id FROM cheques c JOIN installments i ON i.id=c.installment_id WHERE c.account_id=? ORDER BY i.sequence_no', loan.id);
      const inst1 = c1.installment_id, inst2 = c2.installment_id;
      const chequeStatus = async (id: string) => (await one(db, 'SELECT status FROM cheques WHERE id=?', id)).status;
      const paid = async (id: string) => Number((await one(db, 'SELECT COALESCE(SUM(CASE WHEN reversal_of IS NULL THEN amount_paise ELSE -amount_paise END),0) total FROM receipts WHERE installment_id=?', id)).total);

      // First part payment → receipt, cash, cheque set aside
      let saved = await savePartPayments(inst1, [{ receivedDate: day, amount: '20000' }], actor);
      assert.equal(saved.paid_paise, 2000000);
      assert.equal(await chequeStatus(c1.id), 'SET_ASIDE');
      const first = saved.part_payments[0];
      assert.equal((await one(db, 'SELECT method FROM receipts WHERE id=?', first.id)).method, 'PART');
      const cutover = await one(db, 'SELECT effective_date FROM cash_cutover WHERE id=1');
      if (cutover && cutover.effective_date <= day) assert.ok(await one(db, "SELECT m.id FROM cash_movements m WHERE m.kind='COLLECTION' AND m.source_id=?", first.id), 'collection posted to cash');

      // Unchanged row kept, new row added
      saved = await savePartPayments(inst1, [{ id: first.id, receivedDate: day, amount: '20000' }, { receivedDate: day, amount: '10000' }], actor);
      assert.equal(saved.part_payments.length, 2);
      assert.equal(saved.paid_paise, 3000000);
      assert.equal(await one(db, 'SELECT id FROM receipts WHERE reversal_of=?', first.id), undefined, 'unchanged row not reversed');

      // Changed row → reversed and recorded again
      const second = saved.part_payments.find(p => p.id !== first.id)!;
      saved = await savePartPayments(inst1, [{ id: first.id, receivedDate: day, amount: '15000' }, { id: second.id, receivedDate: day, amount: '10000' }], actor);
      assert.ok(await one(db, "SELECT id FROM receipts WHERE reversal_of=? AND status='REVERSAL'", first.id), 'changed row reversed');
      assert.ok(saved.part_payments.some(p => p.amount_paise === 1500000 && p.id !== first.id));
      assert.equal(saved.paid_paise, 2500000);

      // Without Reverse payments permission, recorded rows can't be changed (adding is fine)

      // Limits
      const ids = saved.part_payments.map(p => p.id);
      await assert.rejects(savePartPayments(inst1, [{ id: ids[0], receivedDate: saved.part_payments[0].received_date, amount: '1' }, { id: ids[1], receivedDate: saved.part_payments[1].received_date, amount: String(saved.part_payments[1].amount_paise / 100) }], actor, false), /Reverse payments permission/);
      await assert.rejects(savePartPayments(inst1, [{ id: ids[0], receivedDate: day, amount: '30000' }, { id: ids[1], receivedDate: day, amount: '30000' }], actor), /exceed the installment amount/);
      assert.equal(await paid(inst1), 2500000);
      await assert.rejects(savePartPayments(inst1, [{ receivedDate: tomorrow, amount: '100' }], actor), /cannot be dated in the future/);
      await assert.rejects(savePartPayments(inst1, [{ id: uuid(), receivedDate: day, amount: '100' }], actor), /Part payment not found/);

      // Cheque screens and undo leave it alone
      await assert.rejects(confirmChequeResult(c1.id, 'PASSED', actor));
      await assert.rejects(resetChequeResult(c1.id, actor), /has part payments/);
      await setInstallmentDate(inst1, tomorrow, actor);
      assert.equal((await one(db, 'SELECT scheduled_date FROM cheques WHERE id=?', c1.id)).scheduled_date, tomorrow);

      // Loan page shows the part payments
      const detail = await accountView(loan.id);
      assert.equal(detail.installments.find((i: any) => i.id === inst1).part_payments.length, 2);
      assert.deepEqual(detail.installments.find((i: any) => i.id === inst2).part_payments, []);

      // Set-aside cheque is not listed as a result on the day it was due
      await run(db, 'UPDATE installments SET due_date=? WHERE id=?', shiftDate(day, -1), inst1);
      await run(db, 'UPDATE cheques SET scheduled_date=? WHERE id=?', shiftDate(day, -1), c1.id);
      const yesterdayRows = (await chequeList('yesterday', shiftDate(day, -1))).rows;
      assert.equal(yesterdayRows.some((r: any) => r.id === c1.id), false, 'set-aside cheque not shown as a result');

      // A normal payment can't be recorded on an installment in part mode
      await assert.rejects(recordReceipt({ amount: '100', method: 'CASH', installmentId: inst1, receivedDate: day, reference: '' }, loan.id, actor), /part payments/);

      // Remove all → cheque back to pending
      saved = await savePartPayments(inst1, [], actor);
      assert.equal(saved.paid_paise, 0);
      assert.equal(await chequeStatus(c1.id), 'PENDING');

      // Reversing the last part payment elsewhere restores the cheque
      saved = await savePartPayments(inst1, [{ receivedDate: day, amount: '5000' }], actor);
      assert.equal(await chequeStatus(c1.id), 'SET_ASIDE');
      await reverseReceipt(saved.part_payments[0].id, { reason: 'x' }, actor);
      assert.equal(await chequeStatus(c1.id), 'PENDING');

      // A bounced cheque is locked: part payments go on its new date
      await setInstallmentDate(inst2, day, actor); // due today, so it can bounce
      await confirmChequeResult(c2.id, 'BOUNCED', actor);
      await assert.rejects(savePartPayments(inst2, [{ receivedDate: day, amount: '100' }], actor), /Add a new date/);
      const next = await addRedeposit(c2.id, tomorrow, actor);
      const nextPart = await savePartPayments(inst2, [{ receivedDate: day, amount: '100' }], actor);
      assert.deepEqual([await chequeStatus(next.id), await chequeStatus(c2.id)], ['SET_ASIDE', 'BOUNCED']);
      await reverseReceipt(nextPart.part_payments[0].id, { reason: 'x' }, actor);
      assert.deepEqual([await chequeStatus(next.id), await chequeStatus(c2.id)], ['PENDING', 'BOUNCED'], 'new date back to Pending; bounced one untouched');
      // a Passed cheque must still be undone first
      await confirmChequeResult(next.id, 'PASSED', actor);
      await assert.rejects(savePartPayments(inst2, [{ receivedDate: day, amount: '100' }], actor), /Undo the cheque result first/);

      // Through loans: cancelled refused, open installment works without a cheque
      const through = await createAccount({ type: 'EXTERNAL', arrangement: 'OWN_STAKE_EXTERNALLY_MANAGED', managerId: manager, face: '100000', rate: '10', agreementDate: day, basis: 'FACE_SHARE', partners: [], schedule: { mode: 'COUNT', count: 2, firstDate: day, intervalDays: 7 } }, actor);
      const [t1, t2] = await all(db, 'SELECT id FROM installments WHERE account_id=? ORDER BY sequence_no', through.id);
      await setInstallmentDecision(t1.id, 'CANCELLED', actor);
      await assert.rejects(savePartPayments(t1.id, [{ receivedDate: day, amount: '100' }], actor), /cancelled/);
      saved = await savePartPayments(t2.id, [{ receivedDate: day, amount: '1000' }], actor);
      assert.equal(saved.paid_paise, 100000);

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  } finally {
    if (previousGanesh === undefined) delete process.env.FINFAM_GANESH_MANAGER_ID; else process.env.FINFAM_GANESH_MANAGER_ID = previousGanesh;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', actor), undefined, 'rolled back');
  await db.$disconnect();
});
