import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one } from '../src/prisma-db.ts';
import { uuid, now } from '../src/service.prisma.ts';
import { migrateOwnerAccount } from '../src/migrate-owner.ts';

test('migrateOwnerAccount backfills email/role on the one pre-migration user and flags the matching party as owner', async () => {
  const id = uuid();
  try {
    await transaction(db, async () => {
      await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true'); // this test's own owner stands in; the rollback restores the real one
      await run(db, "UPDATE users SET email = 'placeholder-' || id || '@example.com' WHERE email IS NULL");
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', id, 'migrate-owner-' + id, 'test-only', now());
      await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', id, 'Migrate Owner Test', 'PERSON', 'OWNER,INVESTOR', '', '', now());

      const result = await migrateOwnerAccount('ayyappan@example.com');
      assert.equal(result.userId, id);

      const user = await one(db, 'SELECT email, role FROM users WHERE id=?', id);
      assert.equal(user.email, 'ayyappan@example.com');
      assert.equal(user.role, 'OWNER');

      const party = await one(db, 'SELECT is_owner FROM parties WHERE id=?', id);
      assert.equal(party.is_owner, true);

      await assert.rejects(migrateOwnerAccount('someone-else@example.com'));

      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  assert.equal(await one(db, 'SELECT id FROM parties WHERE id=?', id), undefined);
  await db.$disconnect();
});
