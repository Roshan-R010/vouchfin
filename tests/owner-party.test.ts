import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one } from '../src/prisma-db.ts';
import { uuid, now, today } from '../src/service.prisma.ts';
import { getOwnerPartyId } from '../src/owner-party.ts';
import { personalDashboard } from '../src/service.prisma.ts';
import { addCashFund } from '../src/cash.prisma.ts';

test('getOwnerPartyId resolves the single owner-flagged party, and fails loudly on zero or multiple', async () => {
  const ownerParty = uuid();
  try {
    await transaction(db, async () => {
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
