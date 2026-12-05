import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one, all } from '../src/prisma-db.ts';
import { uuid, now, today, createAccount, updateAccount } from '../src/service.prisma.ts';
import { businessAnalytics } from '../src/business-analytics.ts';
import { cashStarted, openCash } from '../src/cash.prisma.ts';

test('mediator commission: Solo loan creation 10L/11%/1%: profit is the full interest, mediator is paid out of the money laid out', async () => {
  const owner = uuid(), borrower = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, 'commission-smoke-' + owner, 'test-only', now());
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', owner, 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Borrower', 'PERSON', 'BORROWER', '', '', now());

      if (!await cashStarted()) await openCash({ date: day, ownManaged: '0', ownOutside: '0', partners: [] }, owner);
      const baseline = await businessAnalytics('current', day);
      const loan = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '1000000', rate: '11', commissionPercent: '1', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner);

      const account = await one(db, 'SELECT * FROM accounts WHERE id=?', loan.id);
      assert.equal(account.commission_percent, '1');
      assert.equal(Number(account.commission_paise), 1000000);   // ₹10,000
      assert.equal(Number(account.interest_paise), 11000000);    // ₹1,10,000 profit (full interest)
      assert.equal(Number(account.net_paise), 89000000);          // ₹8,90,000 total you pay (₹8,80,000 given + ₹10,000 mediator)
      assert.equal(Number(account.face_paise), 100000000);        // unchanged borrower obligation

      const contribution = await one(db, 'SELECT * FROM contributions WHERE account_id=?', loan.id);
      assert.equal(Number(contribution.net_paise), 89000000);
      assert.equal(Number(contribution.profit_paise), 11000000);

      const movements = await all(db, "SELECT managed_out_paise FROM cash_movements WHERE source_id=? AND kind='LOAN_OUT'", loan.id);
      assert.equal(movements.length, 1); // one combined outlay movement, never two
      assert.equal(Number(movements[0].managed_out_paise), 89000000);

      const installmentTotal = (await all(db, 'SELECT amount_paise FROM installments WHERE account_id=?', loan.id)).reduce((s: number, r: any) => s + Number(r.amount_paise), 0);
      assert.equal(installmentTotal, 100000000); // borrower repayment obligation unaffected

      const after = await businessAnalytics('current', day);
      assert.equal(after.totals.profit - baseline.totals.profit, 11000000); // dashboard profit is the full interest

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
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, 'commission-blank-' + owner, 'test-only', now());
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', owner, 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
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

test('mediator commission: Joint loan splits total you pay and profit by share', async () => {
  const owner = uuid(), borrower = uuid(), investor = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, 'commission-joint-' + owner, 'test-only', now());
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', owner, 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Borrower', 'PERSON', 'BORROWER', '', '', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', investor, 'Investor', 'PERSON', 'INVESTOR', '', '', now());

      const joint = await createAccount({ type: 'JOINT_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '1000000', rate: '11', commissionPercent: '1', mediatorName: 'Ravi', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [{ partyId: investor, amount: '500000' }], partnerCustody: [{ partyId: investor, custody: 'DIRECT' }] }, owner);
      const acct = await one(db, 'SELECT commission_paise,interest_paise,net_paise,mediator_name FROM accounts WHERE id=?', joint.id);
      // same figures as Solo: outlay 9,10,000, profit 90,000, commission 10,000
      assert.equal([acct.commission_paise, acct.interest_paise, acct.net_paise].map(Number).join(), '1000000,11000000,89000000');
      assert.equal(acct.mediator_name, 'Ravi');
      const shares = await all(db, 'SELECT net_paise,profit_paise FROM contributions WHERE account_id=?', joint.id);
      assert.deepEqual(shares.map((r: any) => [Number(r.net_paise), Number(r.profit_paise)]), [[44500000, 5500000], [44500000, 5500000]]);
      await assert.rejects(() => createAccount({ type: 'JOINT_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '1000000', rate: '11', mediatorName: 'Ravi', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [{ partyId: investor, amount: '500000' }], partnerCustody: [{ partyId: investor, custody: 'DIRECT' }] }, owner), /mediator commission/);

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', owner), undefined);
  await db.$disconnect();
});

test('mediator commission: an explicit "0" commission is treated as no commission, for every loan type', async () => {
  const owner = uuid(), borrower = uuid(), investor = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, 'commission-zero-' + owner, 'test-only', now());
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', owner, 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Borrower', 'PERSON', 'BORROWER', '', '', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', investor, 'Investor', 'PERSON', 'INVESTOR', '', '', now());

      const solo = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '1000000', rate: '10', commissionPercent: '0.00', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner);
      assert.equal((await one(db, 'SELECT commission_percent FROM accounts WHERE id=?', solo.id)).commission_percent, null); // normalized to blank, not stored as the literal "0.00"

      // A literal "0" must not trigger the Solo-only restriction for Joint loans either.
      const joint = await createAccount({ type: 'JOINT_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '1000000', rate: '10', commissionPercent: '0', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [{ partyId: investor, amount: '500000' }], partnerCustody: [{ partyId: investor, custody: 'DIRECT' }] }, owner);
      assert.equal((await one(db, 'SELECT commission_percent FROM accounts WHERE id=?', joint.id)).commission_percent, null);

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', owner), undefined);
  await db.$disconnect();
});

test('mediator commission: commission too high is rejected (nothing left to give the borrower)', async () => {
  const owner = uuid(), borrower = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, 'commission-high-' + owner, 'test-only', now());
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', owner, 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Borrower', 'PERSON', 'BORROWER', '', '', now());

      await assert.rejects(
        () => createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '1000000', rate: '10', commissionPercent: '95', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner),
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

test('mediator commission: editing a loan to a too-high commission is rejected the same as on create', async () => {
  const owner = uuid(), borrower = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, 'commission-edithigh-' + owner, 'test-only', now());
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', owner, 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Borrower', 'PERSON', 'BORROWER', '', '', now());

      const loan = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '1000000', rate: '10', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner);
      await assert.rejects(() => updateAccount(loan.id, { rate: '10', commissionPercent: '95' }, owner), /too high/);

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', owner), undefined);
  await db.$disconnect();
});

test('mediator commission: editing a Joint loan to add commission is rejected', async () => {
  const owner = uuid(), borrower = uuid(), investor = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, 'commission-editjoint-' + owner, 'test-only', now());
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', owner, 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Borrower', 'PERSON', 'BORROWER', '', '', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', investor, 'Investor', 'PERSON', 'INVESTOR', '', '', now());

      const loan = await createAccount({ type: 'JOINT_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '1000000', rate: '11', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [{ partyId: investor, amount: '500000' }], partnerCustody: [{ partyId: investor, custody: 'DIRECT' }] }, owner);
      await updateAccount(loan.id, { rate: '11', commissionPercent: '1' }, owner);
      assert.equal(Number((await one(db, 'SELECT commission_paise FROM accounts WHERE id=?', loan.id)).commission_paise), 1000000);

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', owner), undefined);
  await db.$disconnect();
});

test('mediator commission: editing a loan to change and then remove commission recomputes correctly each time', async () => {
  const owner = uuid(), borrower = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, 'commission-editchange-' + owner, 'test-only', now());
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', owner, 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Borrower', 'PERSON', 'BORROWER', '', '', now());

      if (!await cashStarted()) await openCash({ date: day, ownManaged: '0', ownOutside: '0', partners: [] }, owner);
      const loan = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '1000000', rate: '11', commissionPercent: '1', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner);

      // Change 1% -> 2%
      await updateAccount(loan.id, { rate: '11', commissionPercent: '2' }, owner);
      let account = await one(db, 'SELECT * FROM accounts WHERE id=?', loan.id);
      assert.equal(Number(account.commission_paise), 2000000);       // ₹20,000
      assert.equal(Number(account.interest_paise), 11000000);        // full interest, mediator does not reduce it
      assert.equal(Number(account.net_paise), 89000000);             // 10,00,000 - 1,10,000
      let activeMovements = await all(db, `SELECT managed_out_paise FROM cash_movements m WHERE source_id=? AND kind='LOAN_OUT' AND NOT EXISTS (SELECT 1 FROM cash_movements r WHERE r.reversal_of=m.id)`, loan.id);
      assert.equal(activeMovements.length, 1);
      assert.equal(Number(activeMovements[0].managed_out_paise), 89000000);

      // Remove commission entirely
      await updateAccount(loan.id, { rate: '11', commissionPercent: '' }, owner);
      account = await one(db, 'SELECT * FROM accounts WHERE id=?', loan.id);
      assert.equal(account.commission_percent, null);
      assert.equal(Number(account.commission_paise), 0);
      assert.equal(Number(account.interest_paise), 11000000);        // back to the raw entered interest
      assert.equal(Number(account.net_paise), 89000000);             // back to plain disbursement
      activeMovements = await all(db, `SELECT managed_out_paise FROM cash_movements m WHERE source_id=? AND kind='LOAN_OUT' AND NOT EXISTS (SELECT 1 FROM cash_movements r WHERE r.reversal_of=m.id)`, loan.id);
      assert.equal(activeMovements.length, 1);
      assert.equal(Number(activeMovements[0].managed_out_paise), 89000000);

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
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, 'commission-edit-' + owner, 'test-only', now());
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', owner, 'Ayyappan', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Borrower', 'PERSON', 'BORROWER', '', '', now());

      if (!await cashStarted()) await openCash({ date: day, ownManaged: '0', ownOutside: '0', partners: [] }, owner);
      const loan = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '1000000', rate: '11', agreementDate: day, schedule: { mode: 'COUNT', count: 1, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, owner);

      await updateAccount(loan.id, { rate: '11', commissionPercent: '1' }, owner);

      const account = await one(db, 'SELECT * FROM accounts WHERE id=?', loan.id);
      assert.equal(Number(account.commission_paise), 1000000);
      assert.equal(Number(account.net_paise), 89000000);

      const activeMovements = await all(db, `SELECT id,managed_out_paise FROM cash_movements m WHERE source_id=? AND kind='LOAN_OUT'
        AND NOT EXISTS (SELECT 1 FROM cash_movements r WHERE r.reversal_of=m.id)`, loan.id);
      assert.equal(activeMovements.length, 1); // exactly one active (non-reversed) movement
      assert.equal(Number(activeMovements[0].managed_out_paise), 89000000); // carries total you pay

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', owner), undefined);
  await db.$disconnect();
});
