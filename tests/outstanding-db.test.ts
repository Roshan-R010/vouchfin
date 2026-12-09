import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, one, all, transaction } from '../src/prisma-db.ts';
import { uuid, now, today, shiftDate, createAccount, updateAccount, confirmChequeResult, addRedeposit, setInstallmentDecision, resetChequeResult } from '../src/service.prisma.ts';
import { externalManagerRules } from '../src/external-managers.ts';
import { outstandingReport } from '../src/outstanding.ts';

// Outstanding Amount against real rows: one loan of each type, with a bounce, a new date, a cancel and a reversal.
test('outstanding amount: my share of what is still owed, per type, from the database', async () => {
  const actor = uuid(), borrower = uuid(), partner = uuid(), day = today(), week = shiftDate(day, -7);
  const [ganesh, trueFinance] = externalManagerRules().map(rule => rule.id);
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', actor, 'outstanding-' + actor, 'test-only', now());
      if (!await one(db, 'SELECT id FROM parties WHERE is_owner=true'))
        await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', uuid(), 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      for (const [id, name, roles] of [[borrower, 'Outstanding Borrower', 'BORROWER'], [partner, 'Outstanding Partner', 'INVESTOR'], [ganesh, 'Ganesh', 'MANAGER,INVESTOR'], [trueFinance, 'True Finance', 'MANAGER']])
        if (!await one(db, 'SELECT id FROM parties WHERE id=?', id))
          await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', id, name, 'PERSON', roles, '', '', now());
      const schedule = (count: number) => ({ mode: 'COUNT', count, firstDate: week, intervalDays: 7 });
      const base = { borrowerId: borrower, rate: '10', agreementDate: week, basis: 'FACE_SHARE', ownerCashSource: 'OUTSIDE' };

      // Solo ₹10,000 in 2 cheques; the first bounces, gets a new date, then passes
      const solo = await createAccount({ ...base, type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', face: '10000', partners: [], schedule: schedule(2) }, actor);
      // Joint ₹30,000: Ayyappan ₹20,000 + partner ₹10,000, 3 cheques; the first passes
      const joint = await createAccount({ ...base, type: 'JOINT_SELF_MANAGED', arrangement: 'NONE', face: '30000', partners: [{ partyId: partner, amount: '10000' }], partnerCustody: [{ partyId: partner, custody: 'DIRECT' }], schedule: schedule(3) }, actor);
      // Through Ganesh ₹50,000 in 5: one Passed, one Cancelled
      const viaGanesh = await createAccount({ ...base, type: 'EXTERNAL', managerId: ganesh, borrowerId: null, face: '50000', partners: [], schedule: schedule(5) }, actor);
      // Through True Finance ₹60,000: Ayyappan ₹40,000 + Ganesh ₹20,000, nothing collected
      const viaPool = await createAccount({ ...base, type: 'EXTERNAL', managerId: trueFinance, borrowerId: null, face: '60000', partners: [{ partyId: ganesh, amount: '20000' }], partnerCustody: [{ partyId: ganesh, custody: 'DIRECT' }], schedule: schedule(3) }, actor);

      const rowOf = async (id: string, only?: string) => (await outstandingReport(only)).sections.flatMap(s => s.rows.map(r => ({ ...r, key: s.key }))).find(r => r.id === id);
      const owed = async (id: string) => (await rowOf(id))?.ownOwed ?? 0;
      assert.deepEqual([await owed(solo.id), await owed(joint.id), await owed(viaGanesh.id), await owed(viaPool.id)], [1000000, 2000000, 5000000, 4000000], 'nothing paid yet: my full share');

      // A bounce is not a payment: still owed. Its new date passing is.
      const soloCheques = await all(db, 'SELECT c.id FROM cheques c JOIN installments i ON i.id=c.installment_id WHERE c.account_id=? ORDER BY i.sequence_no', solo.id);
      await confirmChequeResult(soloCheques[0].id, 'BOUNCED', actor);
      assert.equal(await owed(solo.id), 1000000, 'bounced: still owed in full');
      const newDate = await addRedeposit(soloCheques[0].id, day, actor);
      assert.equal(await owed(solo.id), 1000000, 'a new date alone changes nothing');
      await confirmChequeResult(newDate.id, 'PASSED', actor);
      const soloRow = (await rowOf(solo.id))!;
      assert.deepEqual([soloRow.key, soloRow.ownShare, soloRow.ownReceived, soloRow.ownOwed], ['solo', 1000000, 500000, 500000]);

      // Joint: ₹10,000 received is split 2:1, so I received ₹6,666.67 and am owed ₹13,333.33
      const jointCheque = await one(db, 'SELECT c.id FROM cheques c JOIN installments i ON i.id=c.installment_id WHERE c.account_id=? ORDER BY i.sequence_no LIMIT 1', joint.id);
      await confirmChequeResult(jointCheque.id, 'PASSED', actor);
      const jointRow = (await rowOf(joint.id))!;
      assert.deepEqual([jointRow.key, jointRow.ownShare, jointRow.ownReceived, jointRow.ownOwed, jointRow.loanOwed], ['joint', 2000000, 666667, 1333333, 2000000]);

      // Ganesh: one Passed (₹10,000) and one Cancelled (₹10,000 no longer expected) → ₹30,000 owed
      const ganeshInst = await all(db, 'SELECT id FROM installments WHERE account_id=? ORDER BY sequence_no', viaGanesh.id);
      await setInstallmentDecision(ganeshInst[0].id, 'PASSED', actor);
      await setInstallmentDecision(ganeshInst[1].id, 'CANCELLED', actor);
      const ganeshRow = (await rowOf(viaGanesh.id))!;
      assert.deepEqual([ganeshRow.key, ganeshRow.loanDue, ganeshRow.ownReceived, ganeshRow.ownOwed, ganeshRow.untracked], ['ganesh', 4000000, 1000000, 3000000, false]);

      // True Finance: my part only, flagged as having no collections recorded
      const poolRow = (await rowOf(viaPool.id))!;
      assert.deepEqual([poolRow.key, poolRow.ownShare, poolRow.ownOwed, poolRow.loanOwed, poolRow.untracked], ['trueFinance', 4000000, 4000000, 6000000, true]);

      // Edit Loan "Whose money": Ayyappan and Ganesh half each, then Only Ayyappan (what the form sends)
      await updateAccount(viaPool.id, { basis: 'FACE_SHARE', partners: [{ partyId: ganesh, amount: '30000.00' }], partnerCustody: [{ partyId: ganesh, custody: 'NEW_HELD' }] }, actor);
      const half = (await rowOf(viaPool.id))!;
      assert.deepEqual([half.ownShare, half.loanOwed], [3000000, 6000000], 'half each: my share ₹30,000 of ₹60,000');
      await updateAccount(viaPool.id, { basis: 'FACE_SHARE', partners: [], partnerCustody: [] }, actor);
      const mine = (await rowOf(viaPool.id))!;
      assert.deepEqual([mine.ownShare, mine.loanOwed], [6000000, 6000000], 'only Ayyappan: all of it');
      assert.equal((await all(db, 'SELECT id FROM contributions WHERE account_id=?', viaPool.id)).length, 1);
      await updateAccount(viaPool.id, { basis: 'FACE_SHARE', partners: [{ partyId: ganesh, amount: '20000' }], partnerCustody: [{ partyId: ganesh, custody: 'DIRECT' }] }, actor); // back to the original split

      // Undo Passed reverses the payment: owed again
      await resetChequeResult(jointCheque.id, actor);
      assert.equal(await owed(joint.id), 2000000, 'undone: owed again');

      // Filters: one type, and a month range that excludes these loans
      assert.equal(await rowOf(viaGanesh.id, 'ganesh').then(r => r?.ownOwed), 3000000);
      assert.equal(await rowOf(solo.id, 'ganesh'), undefined, 'Solo hidden when only Ganesh is chosen');
      const old = await outstandingReport(null, '2020-01', '2020-02');
      assert.ok(!old.sections.some(s => s.rows.some(r => [solo.id, joint.id, viaGanesh.id, viaPool.id].includes(r.id))), 'started outside the months');
      await assert.rejects(outstandingReport(null, '2026-13', null), /YYYY-MM/);

      // Defaulted still owes; Completed does not
      await run(db, "UPDATE accounts SET status='DEFAULTED' WHERE id=?", viaPool.id);
      assert.equal((await rowOf(viaPool.id))?.status, 'DEFAULTED');
      await run(db, "UPDATE accounts SET status='COMPLETED' WHERE id=?", viaPool.id);
      assert.equal(await rowOf(viaPool.id), undefined);

      throw new Error('ROLLBACK_CHECK');
    }, 120000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', actor), undefined, 'rolled back');
  await db.$disconnect();
});
