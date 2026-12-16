import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one, all } from '../src/prisma-db.ts';
import { uuid, now, today, createAccount, setInstallmentDecision, savePartPayments } from '../src/service.prisma.ts';
import { expectedCollections } from '../src/expected-collections.ts';

// Everything below rolls back. Uses far-future dates and filters by the loans it creates.
test('expected collections: own cheques, then one section per Through partner, with full amounts', async () => {
  const actor = uuid(), agentOne = uuid(), agentTwo = uuid(), borrower = uuid(), first = '2031-03-03';
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', actor, 'expected-collections-' + actor, 'test-only', now());
      // reuse the real owner when there is one (parties_single_owner allows only one)
      if (!await one(db, 'SELECT id FROM parties WHERE is_owner=true'))
        await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', actor, 'Owner', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', agentOne, 'Agent One Test', 'PERSON', 'MANAGER', '', '', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', agentTwo, 'Agent Two Test', 'ORGANIZATION', 'MANAGER', '', '', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Collections Borrower', 'PERSON', 'BORROWER', '9000000000', '', now());

      const schedule = { mode: 'COUNT', count: 4, firstDate: first, intervalDays: 1 };
      const solo = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '400000', rate: '10', agreementDate: '2031-03-01', basis: 'FACE_SHARE', partners: [], schedule }, actor);
      const viaAgentOne = await createAccount({ type: 'EXTERNAL', arrangement: 'OWN_STAKE_EXTERNALLY_MANAGED', managerId: agentOne, face: '400000', rate: '10', agreementDate: '2031-03-01', basis: 'FACE_SHARE', partners: [], schedule }, actor);
      const viaTrue = await createAccount({ type: 'EXTERNAL', arrangement: 'MANAGED_POOL', managerId: agentTwo, face: '400000', rate: '10', agreementDate: '2031-03-01', basis: 'FACE_SHARE', partners: [], schedule }, actor);

      const agentOneInst = await all(db, 'SELECT * FROM installments WHERE account_id=? ORDER BY sequence_no', viaAgentOne.id);
      await setInstallmentDecision(agentOneInst[0].id, 'CANCELLED', actor);  // cancelled: not expected
      await setInstallmentDecision(agentOneInst[1].id, 'PASSED', actor);     // fully paid: not expected
      await run(db, "INSERT INTO receipts (id,account_id,installment_id,source,method,amount_paise,received_date,created_at) VALUES (?,?,?,'BORROWER','CASH',?,?,?)",
        uuid(), viaAgentOne.id, agentOneInst[2].id, 1000000, first, now());     // partly paid: remaining only

      const report = await expectedCollections(first, '2031-03-05');       // installments 1–3 of 4
      assert.equal(report.date, first);
      assert.equal(report.endDate, '2031-03-05');
      assert.deepEqual(report.sections.filter(s => s.key === 'self' || s.key === agentOne || s.key === agentTwo).map(s => s.key), ['self', agentOne, agentTwo], 'Solo / Joint, then one section per Through partner by name');
      const mine = (key: string, id: string) => report.sections.find(s => s.key === key)!.rows.filter(r => r.account_id === id);

      const own = mine('self', solo.id);
      assert.deepEqual(own.map(r => r.sequence_no), [1, 2, 3]);
      assert.ok(own.every(r => r.installment_count === 4 && r.amount_paise === 10000000 && r.borrower_name === 'Collections Borrower'));

      const g = mine(agentOne, viaAgentOne.id);
      assert.deepEqual(g.map(r => [r.sequence_no, r.amount_paise]), [[3, 9000000]], 'cancelled and paid skipped, partial shows remaining');
      assert.equal(report.sections[1].label, 'Agent One Test');

      const t = mine('agentTwo', viaTrue.id);
      assert.deepEqual(t.map(r => r.sequence_no), [1, 2, 3]);
      assert.equal(mine(agentOne, viaTrue.id).length, 0, 'split by manager id');

      for (const s of report.sections) assert.equal(s.amount, s.rows.reduce((n, r) => n + r.amount_paise, 0));
      assert.equal(report.amount, report.sections.reduce((n, s) => n + s.amount, 0));
      await assert.rejects(expectedCollections('2031-03-05', '2031-03-01'), /End date/);
      assert.deepEqual(report.yetToCollect.rows, [], 'nothing part-paid yet');

      // Part payment on Solo installment 1 (due 3 Mar): ₹40,000 of ₹1,00,000
      const [soloFirst] = await all(db, 'SELECT id FROM installments WHERE account_id=? ORDER BY sequence_no', solo.id);
      await savePartPayments(soloFirst.id, [{ receivedDate: today(), amount: '40000' }], actor);
      const inRange = await expectedCollections(first, '2031-03-05');
      const partRow = inRange.sections[0].rows.find(r => r.account_id === solo.id && r.sequence_no === 1)!;
      assert.equal(partRow.amount_paise, 6000000, 'date in range → remaining amount, counted in the total');
      assert.equal(partRow.part_paid_paise, 4000000);
      assert.equal(inRange.amount, inRange.sections.reduce((n, s) => n + s.amount, 0));
      assert.deepEqual(inRange.yetToCollect.rows, [], 'in range, so not repeated below');

      // Range after its date → listed under Yet to collect, not in the total
      const later = await expectedCollections('2031-03-04', '2031-03-05');
      assert.equal(later.sections[0].rows.some(r => r.account_id === solo.id && r.sequence_no === 1), false);
      const left = later.yetToCollect.rows.filter(r => r.account_id === solo.id);
      assert.deepEqual(left.map(r => [r.sequence_no, r.due_date, r.amount_paise, r.section]), [[1, first, 6000000, 'self']]);
      assert.equal(later.amount, later.sections.reduce((n, s) => n + s.amount, 0), 'yet to collect not in the total');
      assert.equal((await expectedCollections('2031-03-04', '2031-03-05', agentOne)).yetToCollect.rows.some(r => r.account_id === solo.id), false, 'type filter applies');

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', actor), undefined);
  await db.$disconnect();
});
