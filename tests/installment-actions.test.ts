import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one, all } from '../src/prisma-db.ts';
import { uuid, now, today, createAccount, setInstallmentDate, setInstallmentDecision } from '../src/service.prisma.ts';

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
