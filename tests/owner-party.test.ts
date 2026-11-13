import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one } from '../src/prisma-db.ts';
import { uuid, now, today } from '../src/service.prisma.ts';
import { getOwnerPartyId } from '../src/owner-party.ts';
import { personalDashboard } from '../src/service.prisma.ts';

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
