import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one } from '../src/prisma-db.ts';
import { uuid, now, listContacts, saveContacts } from '../src/service.prisma.ts';

test('saveContacts validates, normalizes primary, drops blank rows, preserves order', async () => {
  const owner = uuid(), borrower = uuid();
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, 'contacts-smoke-' + owner, 'test-only', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Contact Co', 'ORGANIZATION', 'BORROWER', '', '', now());

      await saveContacts(borrower, [
        { label: 'Phone Number', phoneNumber: '9876543210', isPrimary: true },
        { label: 'Office', phoneNumber: '044-12345678' },
      ], owner);
      let contacts = await listContacts(borrower);
      assert.equal(contacts.length, 2);
      assert.equal(contacts[0].label, 'Phone Number');
      assert.equal(contacts[0].is_primary, true);
      assert.equal(contacts[0].sort_order, 0);
      assert.equal(contacts[1].label, 'Office');
      assert.equal(contacts[1].is_primary, false);
      assert.equal(contacts[1].sort_order, 1);

      // Fully blank row is silently dropped.
      await saveContacts(borrower, [{ label: '', phoneNumber: '' }], owner);
      contacts = await listContacts(borrower);
      assert.equal(contacts.length, 0);

      // No row marked primary -> first becomes primary.
      await saveContacts(borrower, [
        { label: 'Phone Number', phoneNumber: '111' },
        { label: 'Phone Number 2', phoneNumber: '222' },
      ], owner);
      contacts = await listContacts(borrower);
      assert.equal(contacts[0].is_primary, true);
      assert.equal(contacts[1].is_primary, false);

      // More than one marked primary -> only the first kept.
      await saveContacts(borrower, [
        { label: 'Phone Number', phoneNumber: '111', isPrimary: true },
        { label: 'Phone Number 2', phoneNumber: '222', isPrimary: true },
      ], owner);
      contacts = await listContacts(borrower);
      assert.equal(contacts[0].is_primary, true);
      assert.equal(contacts[1].is_primary, false);

      // Rows come pre-labelled ("Phone Number"), so a label with no number is dropped, not refused.
      await saveContacts(borrower, [{ label: 'Phone Number', phoneNumber: '' }, { label: 'Office', phoneNumber: '333' }], owner);
      contacts = await listContacts(borrower);
      assert.deepEqual(contacts.map((c: any) => c.phone_number), ['333']);
      // A number with no label is refused.
      await assert.rejects(() => saveContacts(borrower, [{ label: '', phoneNumber: '444' }], owner), /needs a label/);

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM users WHERE id=?', owner), undefined);
  await db.$disconnect();
});
