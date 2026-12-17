import { db, all, run, transaction } from './database.ts';

export async function migrateOwnerAccount(email: string): Promise<{ userId: string }> {
  return transaction(async () => {
    const rows = await all('SELECT id FROM users WHERE email IS NULL');
    if (rows.length !== 1) throw new Error(`Expected exactly one pre-migration user with email IS NULL, found ${rows.length}.`);
    const userId = rows[0].id;
    await run("UPDATE users SET email=?, role='OWNER' WHERE id=?", email, userId);
    await run('UPDATE parties SET is_owner=true WHERE id=?', userId);
    return { userId };
  });
}
