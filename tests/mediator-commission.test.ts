import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one, all } from '../src/prisma-db.ts';
import { uuid, now, today, createAccount, updateAccount } from '../src/service.prisma.ts';
import { businessAnalytics } from '../src/business-analytics.ts';
import { cashStarted, openCash } from '../src/cash.prisma.ts';

test('mediator commission: Solo loan creation produces the confirmed 10L/11%/1% figures', async () => {
  const owner = uuid(), borrower = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users VALUES (?,?,?,?)', owner, 'commission-smoke-' + owner, 'test-only', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', owner, 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Borrower', 'PERSON', 'BORROWER', '', '', now());

      if (!await cashStarted()) await openCash({ date: day, ownManaged: '0', ownOutside: '0', partners: [] }, owner);
      const baseline = await businessAnalytics('current', day);
      const loan = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '1000000', rate: '11', commissionPercent: '1', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner);

      const account = await one(db, 'SELECT * FROM accounts WHERE id=?', loan.id);
      assert.equal(account.commission_percent, '1');
      assert.equal(Number(account.commission_paise), 1000000);   // ₹10,000
      assert.equal(Number(account.interest_paise), 9000000);     // ₹90,000 net profit
      assert.equal(Number(account.net_paise), 91000000);          // ₹9,10,000 actual outlay
      assert.equal(Number(account.face_paise), 100000000);        // unchanged borrower obligation

      const contribution = await one(db, 'SELECT * FROM contributions WHERE account_id=?', loan.id);
      assert.equal(Number(contribution.net_paise), 91000000);
      assert.equal(Number(contribution.profit_paise), 9000000);

      const movements = await all(db, "SELECT managed_out_paise FROM cash_movements WHERE source_id=? AND kind='LOAN_OUT'", loan.id);
      assert.equal(movements.length, 1); // one combined outlay movement, never two
      assert.equal(Number(movements[0].managed_out_paise), 91000000);

      const installmentTotal = (await all(db, 'SELECT amount_paise FROM installments WHERE account_id=?', loan.id)).reduce((s: number, r: any) => s + Number(r.amount_paise), 0);
      assert.equal(installmentTotal, 100000000); // borrower repayment obligation unaffected

      const after = await businessAnalytics('current', day);
      assert.equal(after.totals.profit - baseline.totals.profit, 9000000); // dashboard reflects commission-adjusted profit, not raw interest (1,10,000)

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', owner), undefined);
  await db.$disconnect();
});

test('mediator commission: blank commission is identical to the pre-feature calculation', async () => {
  const owner = uuid(), borrower = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users VALUES (?,?,?,?)', owner, 'commission-blank-' + owner, 'test-only', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', owner, 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Borrower', 'PERSON', 'BORROWER', '', '', now());

      const loan = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '1000000', rate: '10', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner);
      const account = await one(db, 'SELECT * FROM accounts WHERE id=?', loan.id);
      assert.equal(account.commission_percent, null);
      assert.equal(Number(account.commission_paise), 0);
      assert.equal(Number(account.interest_paise), 10000000); // ₹1,00,000, unchanged formula
      assert.equal(Number(account.net_paise), 90000000);       // ₹9,00,000, unchanged formula

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', owner), undefined);
  await db.$disconnect();
});

test('mediator commission: nonzero commission is rejected for Joint loans', async () => {
  const owner = uuid(), borrower = uuid(), investor = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users VALUES (?,?,?,?)', owner, 'commission-joint-' + owner, 'test-only', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', owner, 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Borrower', 'PERSON', 'BORROWER', '', '', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', investor, 'Investor', 'PERSON', 'INVESTOR', '', '', now());

      await assert.rejects(
        () => createAccount({ type: 'JOINT_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '1000000', rate: '11', commissionPercent: '1', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [{ partyId: investor, amount: '500000' }] }, owner),
        /Solo loans only/
      );

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', owner), undefined);
  await db.$disconnect();
});

test('mediator commission: commission too high is rejected (net profit would be negative)', async () => {
  const owner = uuid(), borrower = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users VALUES (?,?,?,?)', owner, 'commission-high-' + owner, 'test-only', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', owner, 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Borrower', 'PERSON', 'BORROWER', '', '', now());

      await assert.rejects(
        () => createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '1000000', rate: '10', commissionPercent: '6', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner),
        /too high/
      );

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', owner), undefined);
  await db.$disconnect();
});

test('mediator commission: editing a loan to add commission reconciles cash without duplicate deduction', async () => {
  const owner = uuid(), borrower = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users VALUES (?,?,?,?)', owner, 'commission-edit-' + owner, 'test-only', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', owner, 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Borrower', 'PERSON', 'BORROWER', '', '', now());

      if (!await cashStarted()) await openCash({ date: day, ownManaged: '0', ownOutside: '0', partners: [] }, owner);
      const loan = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '1000000', rate: '11', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner);

      await updateAccount(loan.id, { rate: '11', commissionPercent: '1' }, owner);

      const account = await one(db, 'SELECT * FROM accounts WHERE id=?', loan.id);
      assert.equal(Number(account.commission_paise), 1000000);
      assert.equal(Number(account.net_paise), 91000000);

      const activeMovements = await all(db, `SELECT id,managed_out_paise FROM cash_movements m WHERE source_id=? AND kind='LOAN_OUT'
        AND NOT EXISTS (SELECT 1 FROM cash_movements r WHERE r.reversal_of=m.id)`, loan.id);
      assert.equal(activeMovements.length, 1); // exactly one active (non-reversed) movement
      assert.equal(Number(activeMovements[0].managed_out_paise), 91000000); // carries the new combined outlay

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', owner), undefined);
  await db.$disconnect();
});
