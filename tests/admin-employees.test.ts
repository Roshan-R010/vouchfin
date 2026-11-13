import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { db, run, one } from '../src/prisma-db.ts';
import { uuid, now, listEmployees, inviteEmployee, updateEmployeePermissions, revokeEmployee } from '../src/service.prisma.ts';

async function cleanup(id: string) {
  await run(db, 'DELETE FROM sessions WHERE user_id=?', id);
  await run(db, 'DELETE FROM audit_events WHERE actor_id=?', id);
  await run(db, 'DELETE FROM users WHERE id=?', id);
}

test('inviteEmployee creates a row with google_sub null and the given permissions', async () => {
  const email = `invite-${uuid()}@example.com`;
  const { id } = await inviteEmployee(email, ['loans', 'cheques'], ['delete_account']);
  try {
    const row = await one(db, 'SELECT email,username,role,google_sub,allowed_pages,allowed_actions,revoked_at FROM users WHERE id=?', id);
    assert.equal(row.email, email);
    assert.equal(row.username, email.split('@')[0], 'username is derived from the email local part, not the raw id');
    assert.equal(row.role, 'EMPLOYEE');
    assert.equal(row.google_sub, null);
    assert.equal(row.revoked_at, null);
    assert.deepEqual(row.allowed_pages, ['loans', 'cheques']);
    assert.deepEqual(row.allowed_actions, ['delete_account']);
    const asParty = await one(db, 'SELECT id FROM parties WHERE id=?', id);
    assert.equal(asParty, undefined, 'an employee must never be created as a party');
    const listed = await listEmployees();
    assert.ok(listed.some(e => e.id === id && e.email === email));
  } finally {
    await cleanup(id);
  }
  await db.$disconnect();
});

test('inviteEmployee rejects a duplicate email', async () => {
  const email = `dup-${uuid()}@example.com`;
  const { id } = await inviteEmployee(email, [], []);
  try {
    await assert.rejects(inviteEmployee(email, [], []));
  } finally {
    await cleanup(id);
  }
  await db.$disconnect();
});

test('updateEmployeePermissions changes allowed_pages/allowed_actions for an existing row', async () => {
  const email = `update-${uuid()}@example.com`;
  const { id } = await inviteEmployee(email, ['loans'], []);
  try {
    await updateEmployeePermissions(id, ['parties', 'documents'], ['delete_party']);
    const row = await one(db, 'SELECT allowed_pages,allowed_actions FROM users WHERE id=?', id);
    assert.deepEqual(row.allowed_pages, ['parties', 'documents']);
    assert.deepEqual(row.allowed_actions, ['delete_party']);
  } finally {
    await cleanup(id);
  }
  await db.$disconnect();
});

test("revokeEmployee sets revoked_at and deletes that user's session rows", async () => {
  const email = `revoke-${uuid()}@example.com`;
  const { id } = await inviteEmployee(email, ['loans'], []);
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  try {
    await run(db, 'INSERT INTO sessions VALUES (?,?,?,?)', digest(uuid()), id, uuid(), new Date(Date.now() + 86400000).toISOString());
    const before = await one(db, 'SELECT COUNT(*)::int AS n FROM sessions WHERE user_id=?', id);
    assert.equal(before.n, 1);
    await revokeEmployee(id);
    const row = await one(db, 'SELECT revoked_at FROM users WHERE id=?', id);
    assert.ok(row.revoked_at);
    const after = await one(db, 'SELECT COUNT(*)::int AS n FROM sessions WHERE user_id=?', id);
    assert.equal(after.n, 0);
  } finally {
    await cleanup(id);
  }
  await db.$disconnect();
});

test('revokeEmployee rejects a role=ADMIN target, preventing permanent lockout (Finding 4)', async () => {
  const id = uuid();
  await run(db, 'INSERT INTO users (id,username,password_hash,created_at,role) VALUES (?,?,?,?,?)', id, 'admin-lockout-test-' + id, 'test-only', now(), 'ADMIN');
  try {
    await assert.rejects(revokeEmployee(id), /admin account cannot be revoked/i);
    const row = await one(db, 'SELECT revoked_at FROM users WHERE id=?', id);
    assert.equal(row.revoked_at, null, 'the ADMIN row must remain un-revoked');
  } finally {
    await cleanup(id);
  }
  await db.$disconnect();
});

async function seedSession(opts: { role: string; allowedPages?: string[]; allowedActions?: string[] }) {
  const id = uuid(), token = uuid(), csrf = uuid();
  await run(db, 'INSERT INTO users (id,username,password_hash,created_at,role,allowed_pages,allowed_actions) VALUES (?,?,?,?,?,?,?)', id, 'admin-route-test-' + id, 'test-only', now(), opts.role, opts.allowedPages || [], opts.allowedActions || []);
  const expiresAt = new Date(Date.now() + 86400000).toISOString();
  await run(db, 'INSERT INTO sessions VALUES (?,?,?,?)', createHash('sha256').update(token).digest('hex'), id, csrf, expiresAt);
  return { id, cookie: 'session=' + token, csrf };
}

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

test('POST /api/admin/employees is 403 for an EMPLOYEE even one with every other page permission granted', async () => {
  const allPagesButAdmin = ['business_dashboard', 'personal_dashboard', 'loans', 'receipts', 'cheques', 'distributions', 'parties', 'documents', 'cash', 'notifications', 'audit'];
  const seed = await seedSession({ role: 'EMPLOYEE', allowedPages: allPagesButAdmin, allowedActions: ['delete_account', 'delete_party', 'reverse_receipt', 'confirm_cheque_result', 'record_distribution', 'delete_document'] });
  try {
    await withServer(async base => {
      const response = await fetch(base + '/api/admin/employees', {
        method: 'POST',
        headers: { cookie: seed.cookie, 'x-csrf-token': seed.csrf, 'content-type': 'application/json' },
        body: JSON.stringify({ email: `blocked-${uuid()}@example.com`, allowedPages: [], allowedActions: [] }),
      });
      assert.equal(response.status, 403);
      const getResponse = await fetch(base + '/api/admin/employees', { headers: { cookie: seed.cookie } });
      assert.equal(getResponse.status, 403);
    });
  } finally {
    await cleanup(seed.id);
  }
  await db.$disconnect();
});

test('GET and PATCH /api/admin/employees are 200 for an ADMIN', async () => {
  const seed = await seedSession({ role: 'ADMIN' });
  const email = `admin-route-${uuid()}@example.com`;
  const invited = await inviteEmployee(email, ['loans'], []);
  try {
    await withServer(async base => {
      const list = await fetch(base + '/api/admin/employees', { headers: { cookie: seed.cookie } });
      assert.equal(list.status, 200);
      const patch = await fetch(base + `/api/admin/employees/${invited.id}`, {
        method: 'PATCH',
        headers: { cookie: seed.cookie, 'x-csrf-token': seed.csrf, 'content-type': 'application/json' },
        body: JSON.stringify({ allowedPages: ['cash'], allowedActions: [] }),
      });
      assert.equal(patch.status, 200);
      const row = await one(db, 'SELECT allowed_pages FROM users WHERE id=?', invited.id);
      assert.deepEqual(row.allowed_pages, ['cash']);
      const revoke = await fetch(base + `/api/admin/employees/${invited.id}`, {
        method: 'PATCH',
        headers: { cookie: seed.cookie, 'x-csrf-token': seed.csrf, 'content-type': 'application/json' },
        body: JSON.stringify({ revoke: true }),
      });
      assert.equal(revoke.status, 200);
      const revoked = await one(db, 'SELECT revoked_at FROM users WHERE id=?', invited.id);
      assert.ok(revoked.revoked_at);
    });
  } finally {
    await cleanup(invited.id);
    await cleanup(seed.id);
  }
  await db.$disconnect();
});
