import { db, all, run, transaction } from './prisma-db.ts';

export async function migrateOwnerAccount(email: string): Promise<{ userId: string }> {
  return transaction(db, async () => {
    const rows = await all(db, 'SELECT id FROM users WHERE email IS NULL');
    if (rows.length !== 1) throw new Error(`Expected exactly one pre-migration user with email IS NULL, found ${rows.length}.`);
    const userId = rows[0].id;
    await run(db, "UPDATE users SET email=?, role='ADMIN' WHERE id=?", email, userId);
    await run(db, 'UPDATE parties SET is_owner=true WHERE id=?', userId);
    return { userId };
  });
}
