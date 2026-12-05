import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { db, run, transaction, one, all } from '../src/prisma-db.ts';
import { uuid, now, today } from '../src/service.prisma.ts';
import { getOwnerPartyId } from '../src/owner-party.ts';
import { personalDashboard, createAccount, updateAccount, accountView, deleteAccount } from '../src/service.prisma.ts';
import { addCashFund } from '../src/cash.prisma.ts';

test('getOwnerPartyId resolves the single owner-flagged party, and fails loudly on zero or multiple', async () => {
  const ownerParty = uuid();
  try {
    await transaction(db, async () => {
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await assert.rejects(getOwnerPartyId(), /Owner party is not configured correctly\./);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', ownerParty, 'Owner Party Test', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      assert.equal(await getOwnerPartyId(), ownerParty);
      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM parties WHERE id=?', ownerParty), undefined);
  await db.$disconnect();
});

test('personal dashboard and personal-analytics figures are identical for the owner-flagged party regardless of which user id calls them', async () => {
  const ownerParty = uuid(), borrower = uuid(), accountId = uuid(), contributionId = uuid(), ownerUserId = uuid(), otherUserId = uuid();
  const day = today(), stamp = now();
  try {
    await transaction(db, async () => {
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', ownerParty, 'Owner Party Test', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Dashboard Test Borrower', 'ORGANIZATION', 'BORROWER', '', '', now());
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', otherUserId, 'owner-party-other-' + otherUserId, 'test-only', now());
      await run(db, 'INSERT INTO accounts (id,reference,type,arrangement,borrower_id,manager_id,face_paise,interest_paise,net_paise,rate_text,rounding_policy,agreement_date,funded_date,status,notes,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', accountId, 'OWNER-PARTY-TEST-' + accountId.slice(0, 8), 'SOLO_SELF_MANAGED', 'NONE', borrower, null, 100000, 10000, 90000, '10', 'half-up', day, null, 'ACTIVE', '', stamp, stamp);
      await run(db, 'INSERT INTO contributions (id,account_id,party_id,input_basis,entered_paise,face_paise,net_paise,profit_paise) VALUES (?,?,?,?,?,?,?,?)', contributionId, accountId, ownerParty, 'FACE_SHARE', 100000, 100000, 90000, 10000);

      assert.notEqual(ownerUserId, ownerParty);
      const asOwnerUser = await personalDashboard(ownerUserId);
      const asOtherUser = await personalDashboard(otherUserId);
      for (const result of [asOwnerUser, asOtherUser]) {
        const row = result.accounts.find((a: any) => a.id === accountId);
        assert.ok(row, 'owner party contribution row must be present regardless of calling user id');
        assert.equal(row.own_face, 100000);
        assert.equal(row.own_net, 90000);
        assert.equal(row.own_profit, 10000);
      }
      assert.deepEqual(asOwnerUser, asOtherUser);
      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM parties WHERE id=?', ownerParty), undefined);
  await db.$disconnect();
});

test('addCashFund attributes the owner\'s own cash allocation to the owner party id, not the acting employee id', async () => {
  const ownerParty = uuid(), employeeUserId = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', ownerParty, 'Owner Party Test', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      const cutover = await one(db, 'SELECT effective_date FROM cash_cutover WHERE id=1');
      assert.ok(cutover, 'cash tracking must already be started for this test to be meaningful');
      const receivedOn = day >= cutover.effective_date ? day : cutover.effective_date;
      assert.notEqual(employeeUserId, ownerParty);
      const fund = await addCashFund({ amount: '500', source: 'Employee-run test fund', date: receivedOn }, employeeUserId);
      const allocation = await one(db, 'SELECT ca.party_id FROM cash_allocations ca JOIN cash_movements cm ON cm.id=ca.movement_id WHERE cm.source_id=?', fund.id);
      assert.ok(allocation, 'allocation row must exist');
      assert.equal(allocation.party_id, ownerParty);
      assert.notEqual(allocation.party_id, employeeUserId);
      const movement = await one(db, 'SELECT actor_id FROM cash_movements WHERE source_id=?', fund.id);
      assert.equal(movement.actor_id, employeeUserId, 'who performed the action must stay the real actor, unaffected by the ownership fix');
      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM parties WHERE id=?', ownerParty), undefined);
  await db.$disconnect();
});

test('createAccount and updateAccount attribute the owner contribution to the owner party id, not whichever employee id acts (Finding 1)', async () => {
  const ownerParty = uuid(), employeeActor = uuid(), borrower = uuid();
  const day = today();
  try {
    await transaction(db, async () => {
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', ownerParty, 'Owner Party Test', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Finding1 Test Borrower', 'PERSON', 'BORROWER', '', '', now());
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at,role) VALUES (?,?,?,?,?)', employeeActor, 'finding1-employee-' + employeeActor, 'test-only', now(), 'EMPLOYEE');
      assert.notEqual(employeeActor, ownerParty, 'the acting employee id must differ from the owner party id for this test to be meaningful');

      // An Employee (non-owner actor) creating a loan must not fail the investor check, and the
      // sole contribution must be attributed to the real owner party, not the acting employee id.
      const loan = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '10000', rate: '10', agreementDate: day, schedule: { mode: 'COUNT', count: 5, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, employeeActor);
      let view = await accountView(loan.id);
      assert.equal(view.contributions.length, 1);
      assert.equal(view.contributions[0].party_id, ownerParty, 'the sole contribution must belong to the owner party, not the acting employee');

      // Editing financial terms as the same non-owner actor must keep the owner contribution intact,
      // not reclassify the real owner as a second "partner" contribution.
      await updateAccount(loan.id, { rate: '12' }, employeeActor);
      view = await accountView(loan.id);
      assert.equal(view.contributions.length, 1, 'editing financial terms as a non-owner actor must not add a spurious partner contribution');
      assert.equal(view.contributions[0].party_id, ownerParty);
      assert.equal(view.account.rate_text, '12');

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM parties WHERE id=?', ownerParty), undefined);
  await db.$disconnect();
});

// Distribution-guard check below exercises the real HTTP route (the fix lives inline in server.prisma.ts,
// not in a service function), so it needs committed rows a second DB connection (the HTTP server) can see.
// It can't use the transaction()+rollback pattern above; data is committed directly and cleaned up manually.
async function withServer(fn: (base: string) => Promise<void>) {
  process.env.NODE_ENV = 'test';
  const { startServer } = await import('../server.prisma.ts');
  const server = startServer(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    await fn(`http://127.0.0.1:${(server.address() as any).port}`);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

test('POST /api/accounts/:id/distributions blocks a payout to the owner contribution for a non-owner actor (Finding 1)', async t => {
  // Commits rows (a second connection serves HTTP), so a stand-in owner is only staged on the isolated test database
  const realOwners = await all(db, 'SELECT id FROM parties WHERE is_owner=true');
  if (realOwners.length && process.env.FINFAM_ISOLATED_DB_TEST !== '1') { t.skip('an owner exists; run through npm run test:postgres'); await db.$disconnect(); return; }
  if (realOwners.length) await run(db, 'UPDATE parties SET is_owner=false WHERE id=?', realOwners[0].id);
  const ownerParty = uuid(), employeeActor = uuid(), borrower = uuid();
  const day = today();
  const token = uuid(), csrf = uuid();
  const tokenHash = createHash('sha256').update(token).digest('hex');
  let loanId: string | undefined;
  try {
    await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', ownerParty, 'Owner Party Test', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
    await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Finding1 Distribution Borrower', 'PERSON', 'BORROWER', '', '', now());
    await run(db, 'INSERT INTO users (id,username,password_hash,created_at,role,allowed_pages,allowed_actions) VALUES (?,?,?,?,?,?,?)', employeeActor, 'finding1-dist-employee-' + employeeActor, 'test-only', now(), 'EMPLOYEE', ['loans', 'distributions'], ['record_distribution']);
    await run(db, 'INSERT INTO sessions VALUES (?,?,?,?)', tokenHash, employeeActor, csrf, new Date(Date.now() + 86400000).toISOString());

    const loan = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: '10000', rate: '10', agreementDate: day, schedule: { mode: 'COUNT', count: 5, firstDate: day, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [] }, employeeActor);
    loanId = loan.id;
    const view = await accountView(loan.id);
    const ownerContribution = view.contributions.find((c: any) => c.party_id === ownerParty);
    assert.ok(ownerContribution, 'the owner contribution must exist to attempt a distribution against it');

    await withServer(async base => {
      const response = await fetch(base + `/api/accounts/${loan.id}/distributions`, {
        method: 'POST',
        headers: { cookie: 'session=' + token, 'x-csrf-token': csrf, 'content-type': 'application/json', 'idempotency-key': uuid() },
        body: JSON.stringify({ contributionId: ownerContribution.id, amount: '10', paidDate: day }),
      });
      const payload = await response.json();
      assert.equal(response.status, 400);
      assert.match(payload.error, /external investor/i, 'a non-owner actor must still be blocked from paying out the owner\'s own contribution, keyed off the owner party id, not the actor id');
    });
  } finally {
    if (loanId) await deleteAccount(loanId, employeeActor).catch(() => {});
    // The cash ledger is append-only (deleteAccount only reverses, never deletes), so cash_allocations
    // still references ownerParty by foreign key; remove by party_id directly so cleanup self-heals
    // even if an earlier step in this block throws.
    const ownerMovementIds = (await all(db, 'SELECT DISTINCT movement_id FROM cash_allocations WHERE party_id=?', ownerParty)).map((r: any) => r.movement_id);
    await run(db, 'DELETE FROM cash_allocations WHERE party_id=?', ownerParty);
    if (ownerMovementIds.length) {
      const placeholders = ownerMovementIds.map(() => '?').join(',');
      // Delete in two FK-safe passes instead of one row at a time in SELECT DISTINCT order (Postgres
      // gives no ordering guarantee there): a CORRECTION row's reversal_of references the movement it
      // reverses, so deleting that original first violates cash_movement_reversal_fk. Children
      // (reversal_of IS NOT NULL) must go first, then the rest. reverseCashSource() never reverses an
      // already-reversed movement (see src/cash.prisma.ts), so chains are always exactly one level deep
      // and this two-pass delete is exhaustive, not just "usually enough."
      await run(db, `DELETE FROM cash_movements WHERE id IN (${placeholders}) AND reversal_of IS NOT NULL`, ...ownerMovementIds);
      await run(db, `DELETE FROM cash_movements WHERE id IN (${placeholders})`, ...ownerMovementIds);
    }
    await run(db, 'DELETE FROM sessions WHERE user_id=?', employeeActor);
    await run(db, 'DELETE FROM audit_events WHERE actor_id=?', employeeActor);
    await run(db, 'DELETE FROM users WHERE id=?', employeeActor);
    await run(db, 'DELETE FROM parties WHERE id=?', borrower);
    await run(db, 'DELETE FROM parties WHERE id=?', ownerParty);
    if (realOwners.length) await run(db, 'UPDATE parties SET is_owner=true WHERE id=?', realOwners[0].id);
  }
  await db.$disconnect();
});
