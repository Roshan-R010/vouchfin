import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one, all } from '../src/prisma-db.ts';
import { uuid, now, today, shiftDate, createAccount, accountView, setInstallmentDate, setInstallmentDecision, setInstallmentReceivedDate } from '../src/service.prisma.ts';

// Requires migration 20261118_installment_cancelled. Everything below rolls back.
test('external installments: optional schedule, date change, cancel / undo / passed', async () => {
  const owner = uuid(), manager = uuid(), borrower = uuid(), day = today();
  const previousGanesh = process.env.FINFAM_GANESH_MANAGER_ID;
  process.env.FINFAM_GANESH_MANAGER_ID = manager;
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, 'installment-actions-' + owner, 'test-only', now());
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', owner, 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', manager, 'Ganesh', 'PERSON', 'MANAGER', '', '', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Borrower', 'PERSON', 'BORROWER', '', '', now());

      const noSchedule = await createAccount({ type: 'EXTERNAL', managerId: manager, face: '100000', rate: '10', agreementDate: day, basis: 'FACE_SHARE', partners: [] }, owner);
      assert.equal((await all(db, 'SELECT id FROM installments WHERE account_id=?', noSchedule.id)).length, 0, 'schedule stays optional');

      const loan = await createAccount({ type: 'EXTERNAL', managerId: manager, face: '100000', rate: '10', agreementDate: day, basis: 'FACE_SHARE', partners: [], schedule: { mode: 'COUNT', count: 2, firstDate: day, intervalDays: 7 } }, owner);
      const [first, second] = await all(db, 'SELECT * FROM installments WHERE account_id=? ORDER BY sequence_no', loan.id);
      assert.ok(first && second, 'external schedule saved');
      assert.equal((await all(db, 'SELECT id FROM cheques WHERE account_id=?', loan.id)).length, 0, 'external loans get no cheques');

      await setInstallmentDate(first.id, '2030-01-17', owner);
      assert.equal((await one(db, 'SELECT due_date FROM installments WHERE id=?', first.id)).due_date, '2030-01-17');

      await setInstallmentDecision(first.id, 'CANCELLED', owner);
      await assert.rejects(setInstallmentDecision(first.id, 'PASSED', owner), /cancelled/);
      await setInstallmentDecision(first.id, 'OPEN', owner);
      await setInstallmentDecision(first.id, 'PASSED', owner);
      const paid = await one(db, 'SELECT SUM(amount_paise) total FROM receipts WHERE installment_id=?', first.id);
      assert.equal(Number(paid.total), Number(first.amount_paise), 'passed records the remaining amount');
      await assert.rejects(setInstallmentDecision(first.id, 'CANCELLED', owner), /Reverse it/);
      await assert.rejects(setInstallmentDecision(first.id, 'PASSED', owner), /already paid/);

      // Passed takes the received date; it cannot be in the future or before the loan date
      const dated = await createAccount({ type: 'EXTERNAL', managerId: manager, face: '100000', rate: '10', agreementDate: shiftDate(day, -30), basis: 'FACE_SHARE', partners: [], schedule: { mode: 'COUNT', count: 2, firstDate: shiftDate(day, -20), intervalDays: 7 } }, owner);
      const [d1, d2] = await all(db, 'SELECT * FROM installments WHERE account_id=? ORDER BY sequence_no', dated.id);
      await assert.rejects(setInstallmentDecision(d1.id, 'PASSED', owner, shiftDate(day, 1)), /future/);
      await assert.rejects(setInstallmentDecision(d1.id, 'PASSED', owner, shiftDate(day, -31)), /before the loan date/);
      await setInstallmentDecision(d1.id, 'PASSED', owner, shiftDate(day, -18));
      const receivedOn = async (instId: string) => (await accountView(dated.id)).installments.find((i: any) => i.id === instId).received_on;
      assert.equal(await receivedOn(d1.id), shiftDate(day, -18), 'the loan page shows the received date');
      // an already Passed installment can change its date: same amount, new date, nothing else changes
      await setInstallmentReceivedDate(d1.id, shiftDate(day, -15), owner);
      assert.equal(await receivedOn(d1.id), shiftDate(day, -15));
      const net = await one(db, 'SELECT SUM(CASE WHEN reversal_of IS NULL THEN amount_paise ELSE -amount_paise END) total FROM receipts WHERE installment_id=?', d1.id);
      assert.equal(Number(net.total), Number(d1.amount_paise), 'still paid exactly once');
      await assert.rejects(setInstallmentReceivedDate(d1.id, shiftDate(day, 2), owner), /future/);
      await assert.rejects(setInstallmentReceivedDate(d2.id, day, owner), /Nothing was marked Passed/);
      // changing the date of the last installment keeps the loan Completed
      await setInstallmentDecision(d2.id, 'PASSED', owner);
      assert.equal((await one(db, 'SELECT status FROM accounts WHERE id=?', dated.id)).status, 'COMPLETED');
      await setInstallmentReceivedDate(d2.id, shiftDate(day, -3), owner);
      assert.equal((await one(db, 'SELECT status FROM accounts WHERE id=?', dated.id)).status, 'COMPLETED');
      assert.equal(await receivedOn(d2.id), shiftDate(day, -3));

      const solo = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '100000', rate: '10', agreementDate: day, basis: 'FACE_SHARE', partners: [], schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 } }, owner);
      const soloInst = await one(db, 'SELECT id FROM installments WHERE account_id=?', solo.id);
      await setInstallmentDate(soloInst.id, '2030-02-14', owner);
      assert.equal((await one(db, 'SELECT scheduled_date FROM cheques WHERE installment_id=?', soloInst.id)).scheduled_date, '2030-02-14', 'cheque date follows the installment');
      await assert.rejects(setInstallmentDecision(soloInst.id, 'CANCELLED', owner), /cheque result/);

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  } finally {
    if (previousGanesh === undefined) delete process.env.FINFAM_GANESH_MANAGER_ID; else process.env.FINFAM_GANESH_MANAGER_ID = previousGanesh;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', owner), undefined);
  await db.$disconnect();
});
