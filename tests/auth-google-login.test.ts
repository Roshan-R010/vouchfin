import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one } from '../src/prisma-db.ts';
import { uuid, now, completeGoogleLogin } from '../src/service.prisma.ts';
import type { GoogleIdentity } from '../src/auth/google.ts';

const identity = (email: string, sub: string): GoogleIdentity => ({ email, sub, emailVerified: true });

test('completeGoogleLogin rejects an email with no matching users row, and creates no row', async () => {
  const email = `no-row-${uuid()}@example.com`;
  try {
    await transaction(db, async () => {
      await assert.rejects(completeGoogleLogin(identity(email, 'sub-1')), /Not approved for access\./);
      assert.equal(await one(db, 'SELECT id FROM users WHERE email=?', email), undefined);
      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  await db.$disconnect();
});

test('completeGoogleLogin rejects a revoked user even though the row exists', async () => {
  const id = uuid(), email = `revoked-${id}@example.com`;
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at,email,revoked_at) VALUES (?,?,?,?,?,?)', id, 'revoked-' + id, 'test-only', now(), email, now());
      await assert.rejects(completeGoogleLogin(identity(email, 'sub-1')), /Not approved for access\./);
      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  await db.$disconnect();
});

test('the rejection message for "never invited" and "revoked" is identical', async () => {
  const id = uuid(), revokedEmail = `revoked2-${id}@example.com`, missingEmail = `missing2-${uuid()}@example.com`;
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at,email,revoked_at) VALUES (?,?,?,?,?,?)', id, 'revoked2-' + id, 'test-only', now(), revokedEmail, now());
      let revokedMessage = '', missingMessage = '';
      try { await completeGoogleLogin(identity(revokedEmail, 'sub-1')); } catch (e: any) { revokedMessage = e.message; }
      try { await completeGoogleLogin(identity(missingEmail, 'sub-1')); } catch (e: any) { missingMessage = e.message; }
      assert.ok(revokedMessage);
      assert.equal(revokedMessage, missingMessage);
      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  await db.$disconnect();
});

test('completeGoogleLogin claims google_sub on first login for an invited email', async () => {
  const id = uuid(), email = `invited-${id}@example.com`;
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at,email) VALUES (?,?,?,?,?)', id, 'invited-' + id, 'test-only', now(), email);
      const before = await one(db, 'SELECT google_sub FROM users WHERE id=?', id);
      assert.equal(before.google_sub, null);
      const result = await completeGoogleLogin(identity(email, 'sub-first'));
      assert.equal(result.userId, id);
      assert.equal(result.username, 'invited-' + id);
      assert.ok(result.csrfToken);
      assert.ok(result.sessionToken);
      const after = await one(db, 'SELECT google_sub FROM users WHERE id=?', id);
      assert.equal(after.google_sub, 'sub-first');
      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  await db.$disconnect();
});

test('completeGoogleLogin accepts a returning user whose google_sub already matches', async () => {
  const id = uuid(), email = `returning-${id}@example.com`;
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at,email,google_sub) VALUES (?,?,?,?,?,?)', id, 'returning-' + id, 'test-only', now(), email, 'sub-returning');
      const result = await completeGoogleLogin(identity(email, 'sub-returning'));
      assert.equal(result.userId, id);
      const after = await one(db, 'SELECT google_sub FROM users WHERE id=?', id);
      assert.equal(after.google_sub, 'sub-returning');
      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  await db.$disconnect();
});

test('completeGoogleLogin rejects when google_sub is set but does not match the token sub', async () => {
  const id = uuid(), email = `mismatch-${id}@example.com`;
  try {
    await transaction(db, async () => {
      await run(db, 'INSERT INTO users (id,username,password_hash,created_at,email,google_sub) VALUES (?,?,?,?,?,?)', id, 'mismatch-' + id, 'test-only', now(), email, 'sub-original');
      await assert.rejects(completeGoogleLogin(identity(email, 'sub-different')), /Not approved for access\./);
      const after = await one(db, 'SELECT google_sub FROM users WHERE id=?', id);
      assert.equal(after.google_sub, 'sub-original');
      throw new Error('ROLLBACK_CHECK');
    }, 60000);
  } catch (error: any) {
    if (error.message !== 'ROLLBACK_CHECK') throw error;
  }
  await db.$disconnect();
});

test('two concurrent first-logins for the same invited email: exactly one succeeds, the other is rejected cleanly', async () => {
  const id = uuid(), email = `race-${id}@example.com`;
  await run(db, 'INSERT INTO users (id,username,password_hash,created_at,email) VALUES (?,?,?,?,?)', id, 'race-' + id, 'test-only', now(), email);
  try {
    const sameIdentity = identity(email, 'sub-race');
    // warm up the connection pool first so both calls below actually overlap at the DB level,
    // instead of the second one's connection setup lagging behind the first's full commit
    await Promise.all([one(db, 'SELECT 1 AS x'), one(db, 'SELECT 1 AS x'), one(db, 'SELECT 1 AS x')]);
    const results = await Promise.allSettled([completeGoogleLogin(sameIdentity), completeGoogleLogin(sameIdentity)]);
    const fulfilled = results.filter(r => r.status === 'fulfilled');
    const rejected = results.filter(r => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'exactly one of the two concurrent logins must succeed');
    assert.equal(rejected.length, 1, 'exactly one of the two concurrent logins must be rejected');
    const loserReason = (rejected[0] as PromiseRejectedResult).reason;
    assert.equal(loserReason.message, 'Not approved for access.', 'the race loser must get the same clean 403, not a raw Postgres serialization error');
    assert.equal(loserReason.status, 403);
    const row = await one(db, 'SELECT google_sub FROM users WHERE id=?', id);
    assert.equal(row.google_sub, 'sub-race');
    const sessionCount = await one(db, 'SELECT COUNT(*)::int AS n FROM sessions WHERE user_id=?', id);
    assert.equal(sessionCount.n, 1, 'exactly one session row must have been created');
  } finally {
    await run(db, 'DELETE FROM sessions WHERE user_id=?', id);
    await run(db, 'DELETE FROM users WHERE id=?', id);
  }
  await db.$disconnect();
});

test('POST /api/auth/google fails closed with a clear 500 when GOOGLE_CLIENT_ID is not configured, instead of silently skipping audience verification', async () => {
  const prior = process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_ID;
  process.env.NODE_ENV = 'test'; // server.prisma.ts auto-starts on import unless NODE_ENV is 'test'
  const { startServer } = await import('../server.prisma.ts');
  const server = startServer(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as any).port}`;
    const response = await fetch(base + '/api/auth/google', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken: 'not-a-real-token' }) });
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'Google sign-in is not configured.' });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prior !== undefined) process.env.GOOGLE_CLIENT_ID = prior;
  }
  await db.$disconnect();
});
