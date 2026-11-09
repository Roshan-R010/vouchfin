import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one } from '../src/prisma-db.ts';
import { uuid, now, today, createAccount, listDocuments, createDocumentRecord, getDocumentOrFail, deleteDocumentRecord } from '../src/service.prisma.ts';

test('loan document metadata CRUD is scoped per loan', async () => {
  const owner = uuid(), borrowerA = uuid(), borrowerB = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users VALUES (?,?,?,?)', owner, 'doc-smoke-' + owner, 'test-only', now());
      for (const [id, name] of [[owner, 'Ayyappan'], [borrowerA, 'Borrower A'], [borrowerB, 'Borrower B']]) {
        await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', id, name, 'PERSON', id === owner ? 'OWNER,INVESTOR' : 'BORROWER', '', '', now());
      }
      const loanA = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrowerA, face: '10000', rate: '10', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner);
      const loanB = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrowerB, face: '10000', rate: '10', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner);

      const { id: docId } = await createDocumentRecord(loanA.id, { category: 'AGREEMENT', originalFilename: 'a.pdf', storagePath: `${loanA.id}/x.pdf`, mimeType: 'application/pdf', originalSizeBytes: 1000, storedSizeBytes: 900 }, owner);
      assert.equal((await listDocuments(loanA.id)).length, 1);
      assert.equal((await listDocuments(loanB.id)).length, 0);

      await assert.rejects(() => getDocumentOrFail(loanB.id, docId), /not found/i);

      await deleteDocumentRecord(loanA.id, docId, owner);
      await assert.rejects(() => getDocumentOrFail(loanA.id, docId));

      const { id: id2 } = await createDocumentRecord(loanA.id, { category: '', originalFilename: 'b.png', storagePath: `${loanA.id}/y.webp`, mimeType: 'image/webp', originalSizeBytes: 500, storedSizeBytes: 300 }, owner);
      assert.equal((await listDocuments(loanA.id))[0].category, 'OTHER');
      void id2;
      await assert.rejects(() => createDocumentRecord(loanA.id, { category: 'NOT_REAL', originalFilename: 'c', storagePath: `${loanA.id}/z.pdf`, mimeType: 'application/pdf', originalSizeBytes: 1, storedSizeBytes: 1 }, owner));

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', owner), undefined);
  await db.$disconnect();
});
