import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one } from '../src/prisma-db.ts';
import { uuid, now, today, shiftDate, createAccount, createDocumentRecord, borrowerProfile, markChequeLate, confirmChequeResult } from '../src/service.prisma.ts';
import { partyLoans } from '../src/loan-list.ts';

test('borrower profile aggregates Solo+Joint outstanding across an organisation and its members', async () => {
  const owner = uuid(), org = uuid(), member = uuid(), investor = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, 'profile-smoke-' + owner, 'test-only', now());
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', owner, 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', org, 'Org Textiles', 'ORGANIZATION', 'BORROWER', '', '', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,organization_id) VALUES (?,?,?,?,?,?,?,?)', member, 'Org Member', 'PERSON', 'BORROWER', '', '', now(), org);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,active) VALUES (?,?,?,?,?,?,?,?)', investor, 'Investor One', 'PERSON', 'INVESTOR', '', '', now(), true);

      const solo = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: member, face: '100000', rate: '10', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner);
      const joint = await createAccount({ type: 'JOINT_SELF_MANAGED', arrangement: 'NONE', borrowerId: org, face: '200000', rate: '10', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [{ partyId: investor, amount: '50000' }], ownerCashSource: 'MANAGED', partnerCustody: [{ partyId: investor, custody: 'NEW_HELD' }] }, owner);
      void joint;

      const profile = await borrowerProfile(org);
      assert.equal(profile.overview.totalLoans, 2);
      assert.equal(profile.loans.length, 2);
      assert.equal(profile.overview.outstandingPaise, 10000000 + 20000000);
      assert.equal(profile.overview.activeLoans, 2);
      assert.ok(profile.loans.some((l: any) => l.id === solo.id));

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', owner), undefined);
  await db.$disconnect();
});

test('external loan with a borrower is listed with the manager name and excluded from outstanding', async () => {
  const owner = uuid(), org = uuid(), manager = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, 'profile-ext-' + owner, 'test-only', now());
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', owner, 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', org, 'Org Textiles', 'ORGANIZATION', 'BORROWER', '', '', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', manager, 'Ganesh', 'PERSON', 'MANAGER', '', '', now());

      const solo = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: org, face: '100000', rate: '10', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner);

      const previousGanesh = process.env.FINFAM_GANESH_MANAGER_ID;
      process.env.FINFAM_GANESH_MANAGER_ID = manager;
      try {
        const external = await createAccount({ type: 'EXTERNAL', arrangement: 'OWN_STAKE_EXTERNALLY_MANAGED', borrowerId: org, managerId: manager, face: '500000', rate: '17', agreementDate: day, basis: 'FACE_SHARE', partners: [] }, owner);

        const profile = await borrowerProfile(org);
        assert.equal(profile.loans.length, 2);
        const externalRow = profile.loans.find((l: any) => l.id === external.id);
        assert.equal(externalRow.type, 'EXTERNAL');
        assert.equal(externalRow.manager_name, 'Ganesh');
        assert.equal(profile.overview.outstandingPaise, 10000000, 'External face value must not inflate outstanding');
        assert.ok(profile.loans.some((l: any) => l.id === solo.id));
      } finally {
        if (previousGanesh === undefined) delete process.env.FINFAM_GANESH_MANAGER_ID; else process.env.FINFAM_GANESH_MANAGER_ID = previousGanesh;
      }

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', owner), undefined);
  await db.$disconnect();
});

test('late cheques are counted historically and documents aggregate across loans', async () => {
  const owner = uuid(), borrower = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, 'profile-doc-' + owner, 'test-only', now());
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', owner, 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Doc Borrower', 'ORGANIZATION', 'BORROWER', '', '', now());

      const loanA = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '100000', rate: '10', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner);
      const loanB = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '100000', rate: '10', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner);

      // Late with a new date that is later passed: still counted, as history
      const cheque = await one(db, 'SELECT id FROM cheques WHERE account_id=?', loanA.id);
      const moved = await markChequeLate(cheque.id, owner, shiftDate(day, 3));
      await confirmChequeResult(moved.newChequeId!, 'PASSED', owner);
      // and one on the other loan with no date yet
      const chequeB = await one(db, 'SELECT id FROM cheques WHERE account_id=?', loanB.id);
      await markChequeLate(chequeB.id, owner);

      await createDocumentRecord(loanA.id, { category: 'AGREEMENT', originalFilename: 'a.pdf', storagePath: `${loanA.id}/a.pdf`, mimeType: 'application/pdf', originalSizeBytes: 100, storedSizeBytes: 90 }, owner);
      await createDocumentRecord(loanB.id, { category: 'OTHER', originalFilename: 'b.pdf', storagePath: `${loanB.id}/b.pdf`, mimeType: 'application/pdf', originalSizeBytes: 100, storedSizeBytes: 90 }, owner);

      const profile = await borrowerProfile(borrower);
      assert.equal(profile.overview.lateChequeCount, 2);
      const history = Object.fromEntries(profile.lateCheques.map((c: any) => [c.account_id, [c.cheque_date, c.late_marked_on, c.new_date, c.outcome]]));
      assert.deepEqual(history[loanA.id], [day, day, shiftDate(day, 3), 'PAID']);
      assert.deepEqual(history[loanB.id], [day, day, null, 'NO_DATE']);
      const { lateCheques } = await partyLoans(borrower, day);
      assert.equal(lateCheques.length, 2, 'borrower page gets the same history');
      assert.equal(profile.documents.length, 2);
      assert.ok(profile.documents.some((d: any) => d.account_id === loanA.id && d.original_filename === 'a.pdf'));
      assert.ok(profile.documents.some((d: any) => d.account_id === loanB.id && d.original_filename === 'b.pdf'));

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', owner), undefined);
  await db.$disconnect();
});

test('borrowerProfile 404s for an unknown id', async () => {
  await assert.rejects(() => borrowerProfile(uuid()), /not found/i);
  await db.$disconnect();
});
