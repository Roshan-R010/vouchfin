import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one, all } from '../src/prisma-db.ts';
import { uuid, now } from '../src/service.prisma.ts';

test('backfill creates a primary contact from an existing phone, skips blank phones', async () => {
  const withPhone = uuid(), withoutPhone = uuid();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', withPhone, 'Has Phone Co', 'ORGANIZATION', 'BORROWER', '9876543210', '', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', withoutPhone, 'No Phone Co', 'ORGANIZATION', 'BORROWER', '', '', now());

      await run(db, `INSERT INTO "borrower_contacts" (id, borrower_id, label, phone_number, is_primary, sort_order, created_at, updated_at)
        SELECT gen_random_uuid(), id, 'Phone Number', phone, true, 0, NOW()::text, NOW()::text
        FROM "parties" WHERE id IN (?,?) AND phone IS NOT NULL AND trim(phone) <> ''`, withPhone, withoutPhone);

      const withPhoneContacts = await all(db, 'SELECT * FROM borrower_contacts WHERE borrower_id=?', withPhone);
      assert.equal(withPhoneContacts.length, 1);
      assert.equal(withPhoneContacts[0].label, 'Phone Number');
      assert.equal(withPhoneContacts[0].phone_number, '9876543210');
      assert.equal(withPhoneContacts[0].is_primary, true);
      assert.equal(withPhoneContacts[0].sort_order, 0);

      const withoutPhoneContacts = await all(db, 'SELECT * FROM borrower_contacts WHERE borrower_id=?', withoutPhone);
      assert.equal(withoutPhoneContacts.length, 0);

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM parties WHERE id=?', withPhone), undefined);
  await db.$disconnect();
});
