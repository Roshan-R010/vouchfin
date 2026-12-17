// The guarantee Vouch rests on: one lender can never read or change another's records.
// Enforced by the database, so a query that forgets to filter gets nothing rather than
// someone else's money. If this file fails, the product is not safe to sell.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDatabase, createTestBusiness, LENDER_TABLES, type TestDatabase } from './helpers/test-db.ts';
import { withBusiness, withoutBusiness, one, all, run, transaction } from '../src/database.ts';

let db: TestDatabase;
before(async () => { db = await startTestDatabase(); });
after(async () => { await db.stop(); });
beforeEach(async () => { await db.reset(); });

/** Two lenders, each with one borrower and one loan, both using the same loan reference. */
async function twoLenders() {
  const ramesh = await createTestBusiness(db, 'Ramesh Finance');
  const suresh = await createTestBusiness(db, 'Suresh Finance');
  const seed = (who: typeof ramesh, borrower: string, facePaise: number) =>
    withBusiness(who, () => transaction(async () => {
      const party = await one(`INSERT INTO parties (name, kind, roles) VALUES (?, 'PERSON', 'BORROWER') RETURNING id`, borrower);
      const loan = await one(
        `INSERT INTO loans (reference, type, arrangement, borrower_id, face_paise, interest_paise, net_paise, agreement_date)
         VALUES ('LNDEC17-1', 'SOLO_SELF_MANAGED', 'NONE', ?, ?, ?, ?, '2026-12-17') RETURNING id`,
        party.id, facePaise, facePaise * 0.17, facePaise - facePaise * 0.17,
      );
      return { partyId: party.id, loanId: loan.id };
    }));
  return {
    ramesh: { ...ramesh, ...await seed(ramesh, 'Kumar', 50_00_000_00) },
    suresh: { ...suresh, ...await seed(suresh, 'Selvam', 100_00_000_00) },
  };
}

test('each lender reads only its own loans, borrowers and totals', async () => {
  const { ramesh, suresh } = await twoLenders();

  const seen = (who: { businessId: string }) => withBusiness(who, async () => ({
    loans: await all('SELECT reference, face_paise FROM loans'),
    borrowers: await all('SELECT name FROM parties WHERE roles LIKE ?', '%BORROWER%'),
    total: (await one('SELECT COALESCE(SUM(face_paise), 0) total FROM loans')).total,
  }));

  const mine = await seen(ramesh);
  assert.deepEqual(mine.borrowers.map(p => p.name), ['Kumar']);
  assert.equal(mine.loans.length, 1);
  assert.equal(mine.total, 50_00_000_00, 'a total must not include the other lender');

  const theirs = await seen(suresh);
  assert.deepEqual(theirs.borrowers.map(p => p.name), ['Selvam']);
  assert.equal(theirs.total, 100_00_000_00);
});

test('the same loan reference is free for every lender', async () => {
  const { ramesh } = await twoLenders(); // both already used LNDEC17-1
  await withBusiness(ramesh, async () => {
    await assert.rejects(
      () => run(`INSERT INTO loans (reference, type, arrangement, borrower_id, face_paise, interest_paise, net_paise, agreement_date)
                 VALUES ('LNDEC17-1', 'SOLO_SELF_MANAGED', 'NONE', ?, 100, 17, 83, '2026-12-17')`, ramesh.partyId),
      /unique|duplicate/i,
      'but one lender still cannot use it twice',
    );
  });
});

test('a query that forgets to filter still returns nothing of another lender', async () => {
  const { ramesh, suresh } = await twoLenders();
  await withBusiness(ramesh, async () => {
    // deliberately unfiltered, the mistake this design has to survive
    const rows = await all('SELECT id, face_paise FROM loans ORDER BY face_paise DESC');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, ramesh.loanId);
    const theirs = await one('SELECT id FROM loans WHERE id = ?', suresh.loanId);
    assert.equal(theirs, undefined, 'naming another lender\'s loan id directly finds nothing');
  });
});

test('writes cannot reach another lender', async () => {
  const { ramesh, suresh } = await twoLenders();

  await withBusiness(ramesh, async () => {
    await assert.rejects(
      () => run(`INSERT INTO parties (business_id, name, kind) VALUES (?, 'Planted', 'PERSON')`, suresh.businessId),
      /row-level security/i,
      'cannot insert a row belonging to another lender',
    );
    await assert.rejects(
      () => run('UPDATE parties SET business_id = ? WHERE id = ?', suresh.businessId, ramesh.partyId),
      /row-level security/i,
      'cannot hand its own row to another lender',
    );
    assert.equal((await run('UPDATE loans SET face_paise = 1 WHERE id = ?', suresh.loanId)).changes, 0);
    assert.equal((await run('DELETE FROM parties WHERE id = ?', suresh.partyId)).changes, 0);
    assert.equal((await run('DELETE FROM loans')).changes, 1, 'only its own loan is deleted');
  });

  await withBusiness(suresh, async () => {
    assert.equal((await one('SELECT face_paise FROM loans WHERE id = ?', suresh.loanId)).face_paise, 100_00_000_00,
      'the other lender\'s loan is untouched');
    assert.ok(await one('SELECT id FROM parties WHERE id = ?', suresh.partyId), 'and its borrower is still there');
  });
});

test('a new row gets its lender filled in, and cannot be given another', async () => {
  const { ramesh } = await twoLenders();
  await withBusiness(ramesh, async () => {
    const row = await one(`INSERT INTO parties (name, kind) VALUES ('Auto', 'PERSON') RETURNING business_id`);
    assert.equal(row.business_id, ramesh.businessId);
  });
});

test('with no lender chosen, lender tables read as empty', async () => {
  await twoLenders();
  await withoutBusiness(async () => {
    for (const table of LENDER_TABLES) {
      assert.deepEqual(await all(`SELECT * FROM ${table}`), [], `${table} must be invisible without a business`);
    }
    // sign-in still works: these say which business, so they cannot be scoped to one
    assert.equal((await all('SELECT id FROM businesses')).length, 2);
    assert.equal((await all('SELECT user_id FROM business_members')).length, 2);
  });
});

test('no query can run without a lender context at all', async () => {
  await assert.rejects(() => one('SELECT 1'), /outside a business context/);
});

test('a nested context cannot switch lender mid-request', async () => {
  const { ramesh, suresh } = await twoLenders();
  await withBusiness(ramesh, async () => {
    await assert.rejects(() => withBusiness(suresh, async () => one('SELECT 1')), /Cannot switch business/);
  });
});

test('every table holding lender records is covered by a policy', async () => {
  const { rows } = await db.raw.query<{ table_name: string }>(`
    SELECT c.table_name FROM information_schema.columns c
    WHERE c.table_schema = 'vouch' AND c.column_name = 'business_id'
      AND c.table_name NOT IN ('sessions', 'business_members')
      AND NOT EXISTS (
        SELECT 1 FROM pg_policies p
        WHERE p.schemaname = 'vouch' AND p.tablename = c.table_name AND p.policyname = 'tenant_isolation')`);
  assert.deepEqual(rows.map(r => r.table_name), [], 'a new table was added without tenant isolation');
  const covered = await db.raw.query(`SELECT count(*)::int n FROM pg_policies WHERE schemaname = 'vouch' AND policyname = 'tenant_isolation'`);
  assert.equal((covered.rows[0] as { n: number }).n, LENDER_TABLES.length);
});

test('a failed write leaves nothing behind', async () => {
  const { ramesh } = await twoLenders();
  await withBusiness(ramesh, async () => {
    await assert.rejects(() => transaction(async () => {
      await run(`INSERT INTO parties (name, kind) VALUES ('Ghost', 'PERSON')`);
      throw new Error('something went wrong');
    }));
    assert.equal((await one(`SELECT count(*) n FROM parties WHERE name = 'Ghost'`)).n, 0);
  });
});
