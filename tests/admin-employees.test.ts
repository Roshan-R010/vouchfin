import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { db, run, one, all } from '../src/prisma-db.ts';
import { uuid, now, listEmployees, inviteEmployee, updateEmployee } from '../src/service.prisma.ts';

const made: string[] = [];
async function mk(role: string, pages: string[] = [], actions: string[] = []) {
  const id = uuid();
  await run(db, 'INSERT INTO users (id,username,password_hash,created_at,email,role,allowed_pages,allowed_actions) VALUES (?,?,?,?,?,?,?,?)', id, 'team-test-' + id, 'test-only', now(), `${id}@team-test.example`, role, pages, actions);
  made.push(id);
  return id;
}
async function cleanup() {
  for (const id of made.splice(0)) {
    await run(db, 'DELETE FROM sessions WHERE user_id=?', id);
    await run(db, 'DELETE FROM audit_events WHERE actor_id=? OR entity_id=?', id, id);
    await run(db, 'DELETE FROM users WHERE id=?', id);
  }
}
const row = (id: string) => one(db, 'SELECT role,allowed_pages,allowed_actions,revoked_at FROM users WHERE id=?', id);

test('invite: normalises email, creates an EMPLOYEE, whitelists keys, writes an audit entry', async () => {
  const owner = await mk('OWNER');
  try {
    const email = `  Invite-${uuid()}@Example.com `;
    const { id } = await inviteEmployee(owner, email, ['loans', 'loans', 'cheques'], ['delete_account']);
    made.push(id);
    const r = await one(db, 'SELECT email,role,google_sub,allowed_pages,allowed_actions FROM users WHERE id=?', id);
    assert.equal(r.email, email.trim().toLowerCase());
    assert.equal(r.role, 'EMPLOYEE');
    assert.equal(r.google_sub, null);
    assert.deepEqual(r.allowed_pages, ['loans', 'cheques']);
    assert.equal(await one(db, 'SELECT id FROM parties WHERE id=?', id), undefined, 'an employee must never be created as a party');
    const audit = await one(db, "SELECT detail FROM audit_events WHERE entity_id=? AND action='invited'", id);
    assert.equal(JSON.parse(audit.detail).email, r.email);
    await assert.rejects(inviteEmployee(owner, r.email, [], []), /already has an account/);
    await assert.rejects(inviteEmployee(owner, `x-${uuid()}@example.com`, ['admin'], []), /Unknown page/);
    await assert.rejects(inviteEmployee(owner, `y-${uuid()}@example.com`, [], ['drop_tables']), /Unknown action/);
    await assert.rejects(inviteEmployee(owner, 'not-an-email', [], []), /valid email/);
  } finally { await cleanup(); }
});

test('invite: same email local part gets a unique username instead of failing', async () => {
  const owner = await mk('OWNER');
  try {
    const local = 'same' + uuid().slice(0, 8);
    const a = await inviteEmployee(owner, `${local}@one.example`, [], []), b = await inviteEmployee(owner, `${local}@two.example`, [], []);
    made.push(a.id, b.id);
    const names = (await all(db, 'SELECT username FROM users WHERE id IN (?,?)', a.id, b.id)).map((r: any) => r.username);
    assert.equal(new Set(names).size, 2);
  } finally { await cleanup(); }
});

test('only the Owner can make or remove an Admin; the change is audited and signs the user out', async () => {
  const owner = await mk('OWNER'), admin = await mk('ADMIN'), emp = await mk('EMPLOYEE', ['loans']);
  try {
    await assert.rejects(updateEmployee(admin, emp, { role: 'ADMIN' }), /Only the Owner/);
    await run(db, 'INSERT INTO sessions VALUES (?,?,?,?)', createHash('sha256').update(uuid()).digest('hex'), emp, uuid(), new Date(Date.now() + 86400000).toISOString());
    await updateEmployee(owner, emp, { role: 'ADMIN' });
    assert.equal((await row(emp)).role, 'ADMIN');
    assert.equal((await one(db, 'SELECT COUNT(*)::int AS n FROM sessions WHERE user_id=?', emp)).n, 0);
    const a = await one(db, "SELECT detail FROM audit_events WHERE entity_id=? AND action='role_changed'", emp);
    assert.deepEqual([JSON.parse(a.detail).before, JSON.parse(a.detail).after], ['EMPLOYEE', 'ADMIN']);
    await assert.rejects(updateEmployee(owner, emp, { role: 'OWNER' }), /Admin or Employee/);
    await updateEmployee(owner, emp, { role: 'EMPLOYEE' });
    assert.equal((await row(emp)).role, 'EMPLOYEE');
  } finally { await cleanup(); }
});

test('Admins cannot touch the Owner, other Admins, or themselves; the Owner row is immutable', async () => {
  const owner = await mk('OWNER'), admin = await mk('ADMIN'), other = await mk('ADMIN');
  try {
    for (const [actor, target] of [[admin, owner], [admin, other], [admin, admin], [owner, owner]]) {
      await assert.rejects(updateEmployee(actor, target, { revoke: true }), /cannot change this account/);
      await assert.rejects(updateEmployee(actor, target, { allowedPages: ['loans'] }), /cannot change this account/);
    }
    assert.equal((await row(owner)).revoked_at, null);
    assert.equal((await row(other)).revoked_at, null);
  } finally { await cleanup(); }
});

test('Admin manages Employees: permissions, revoke and restore, with before/after audit', async () => {
  const admin = await mk('ADMIN'), emp = await mk('EMPLOYEE', ['loans']);
  try {
    await updateEmployee(admin, emp, { allowedPages: ['parties', 'documents'], allowedActions: ['delete_party', 'edit_finalized_records'] });
    assert.deepEqual((await row(emp)).allowed_pages, ['parties', 'documents']);
    const a = await one(db, "SELECT detail FROM audit_events WHERE entity_id=? AND action='permissions_updated'", emp);
    assert.deepEqual(JSON.parse(a.detail).before.pages, ['loans']);
    assert.deepEqual(JSON.parse(a.detail).after.pages, ['parties', 'documents']);
    await assert.rejects(updateEmployee(admin, emp, { allowedPages: ['admin'] }), /Unknown page/);
    await run(db, 'INSERT INTO sessions VALUES (?,?,?,?)', createHash('sha256').update(uuid()).digest('hex'), emp, uuid(), new Date(Date.now() + 86400000).toISOString());
    await updateEmployee(admin, emp, { revoke: true });
    assert.ok((await row(emp)).revoked_at);
    assert.equal((await one(db, 'SELECT COUNT(*)::int AS n FROM sessions WHERE user_id=?', emp)).n, 0);
    await updateEmployee(admin, emp, { restore: true });
    assert.equal((await row(emp)).revoked_at, null);
    assert.ok(await one(db, "SELECT id FROM audit_events WHERE entity_id=? AND action='restored'", emp));
    await assert.rejects(updateEmployee(admin, uuid(), { revoke: true }), /not found/);
  } finally { await cleanup(); }
});

test('an Employee with Employee Management cannot escalate: no Admin changes, no new powers, no Employee Management grants', async () => {
  const manager = await mk('EMPLOYEE', ['employees', 'loans', 'cheques'], ['delete_account']);
  const target = await mk('EMPLOYEE'), admin = await mk('ADMIN');
  try {
    await updateEmployee(manager, target, { allowedPages: ['loans'], allowedActions: ['delete_account'] });
    assert.deepEqual((await row(target)).allowed_pages, ['loans']);
    await assert.rejects(updateEmployee(manager, target, { allowedPages: ['cash'] }), /only give permissions you have/);
    await assert.rejects(updateEmployee(manager, target, { allowedActions: ['reverse_receipt'] }), /only give permissions you have/);
    await assert.rejects(updateEmployee(manager, target, { allowedPages: ['employees'] }), /Only an Admin/);
    await assert.rejects(updateEmployee(manager, admin, { allowedPages: ['loans'] }), /cannot change this account/);
    await assert.rejects(updateEmployee(manager, target, { role: 'ADMIN' }), /Only the Owner/);
    await assert.rejects(updateEmployee(manager, manager, { allowedPages: ['loans', 'cheques', 'cash'] }), /cannot change this account/);
    const plain = await mk('EMPLOYEE', ['loans']);
    await assert.rejects(updateEmployee(plain, target, { allowedPages: ['loans'] }), /cannot change this account/);
    await assert.rejects(inviteEmployee(plain, `p-${uuid()}@example.com`, [], []), /Not permitted/);
  } finally { await cleanup(); }
});

test('listEmployees tells each viewer exactly what they can manage', async () => {
  const owner = await mk('OWNER'), admin = await mk('ADMIN'), emp = await mk('EMPLOYEE');
  try {
    const asOwner = await listEmployees(owner), asAdmin = await listEmployees(admin);
    const get = (list: any[], id: string) => list.find(r => r.id === id);
    assert.deepEqual([get(asOwner, admin).canManage, get(asOwner, admin).canEditRole, get(asOwner, owner).canManage], [true, true, false]);
    assert.deepEqual([get(asAdmin, emp).canManage, get(asAdmin, emp).canEditRole, get(asAdmin, owner).canManage, get(asAdmin, admin).isYou], [true, false, false, true]);
  } finally { await cleanup(); }
});

async function seedSession(userId: string) {
  const token = uuid(), csrf = uuid();
  await run(db, 'INSERT INTO sessions VALUES (?,?,?,?)', createHash('sha256').update(token).digest('hex'), userId, csrf, new Date(Date.now() + 86400000).toISOString());
  return { cookie: 'session=' + token, csrf };
}
async function withServer(fn: (base: string) => Promise<void>) {
  process.env.NODE_ENV = 'test';
  const { startServer } = await import('../server.prisma.ts');
  const server = startServer(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    await fn(`http://127.0.0.1:${(server.address() as any).port}`);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}
const call = (base: string, s: { cookie: string; csrf: string }, method: string, path: string, body?: unknown) =>
  fetch(base + path, { method, headers: { cookie: s.cookie, 'x-csrf-token': s.csrf, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

test('HTTP: Employees without the page get 403; Admin works; client-side privilege escalation is refused; changes apply on the next request', async () => {
  const allPages = ['business_dashboard', 'personal_dashboard', 'loans', 'receipts', 'cheques', 'distributions', 'parties', 'documents', 'cash', 'notifications', 'audit'];
  const plain = await mk('EMPLOYEE', allPages), admin = await mk('ADMIN'), owner = await mk('OWNER'), target = await mk('EMPLOYEE', ['loans']);
  const sPlain = await seedSession(plain), sAdmin = await seedSession(admin), sTarget = await seedSession(target);
  try {
    await withServer(async base => {
      assert.equal((await call(base, sPlain, 'GET', '/api/admin/employees')).status, 403);
      assert.equal((await call(base, sPlain, 'POST', '/api/admin/employees', { email: `b-${uuid()}@example.com` })).status, 403);
      const list = await call(base, sAdmin, 'GET', '/api/admin/employees');
      assert.equal(list.status, 200);
      const body = await list.json() as any;
      assert.ok(body.groups.some((g: any) => g.id === 'employees') && body.groups.some((g: any) => g.sensitive));
      assert.equal((await call(base, sAdmin, 'PATCH', `/api/admin/employees/${target}`, { allowedPages: ['cash'] })).status, 200);
      assert.equal((await call(base, sAdmin, 'PATCH', `/api/admin/employees/${target}`, { role: 'ADMIN' })).status, 403);
      assert.equal((await call(base, sAdmin, 'PATCH', `/api/admin/employees/${owner}`, { revoke: true })).status, 403);
      assert.equal((await call(base, sAdmin, 'PATCH', `/api/admin/employees/${plain}`, { allowedPages: ['nonsense'] })).status, 400);
      // effective on the very next request, no re-login
      assert.equal((await call(base, sTarget, 'GET', '/api/accounts')).status, 403, 'loans permission was just removed');
      assert.equal((await call(base, sAdmin, 'PATCH', `/api/admin/employees/${target}`, { revoke: true })).status, 200);
      assert.ok([401, 403].includes((await call(base, sTarget, 'GET', '/api/cash')).status), 'revoked user is cut off immediately');
    });
  } finally { await cleanup(); }
  await db.$disconnect();
});
