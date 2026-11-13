import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// Exercises public/app.js the same way tests/dashboard-navigation.test.ts does: load the
// source into a sandboxed vm context with mocked document/fetch, then call its functions
// directly and assert on the resulting innerHTML string.

function makeContext() {
  const app = { innerHTML: '' };
  const classListState = new WeakMap<object, Set<string>>();
  const getSet = (el: object) => {
    if (!classListState.has(el)) classListState.set(el, new Set());
    return classListState.get(el)!;
  };
  const createElement = (id: string) => {
    const el: any = {
      id, value: '', textContent: '', innerHTML: '', disabled: false,
      classList: {
        toggle(cls: string) { const s = getSet(el); if (s.has(cls)) { s.delete(cls); return false; } s.add(cls); return true; },
        add(cls: string) { getSet(el).add(cls); },
        remove(cls: string) { getSet(el).delete(cls); },
        contains(cls: string) { return getSet(el).has(cls); }
      },
      setAttribute(attr: string, val: string) { el[attr] = val; },
      getAttribute(attr: string) { return el[attr]; },
      addEventListener() {},
      append() {},
      replaceChildren() {}
    };
    return el;
  };
  const elementMap = new Map<string, any>();
  const document = {
    createElement(id: string) { return createElement(id); },
    querySelector(selector: string) {
      if (selector === '#app') return app;
      if (!elementMap.has(selector)) elementMap.set(selector, createElement(selector.replace(/^[#.]/, '')));
      return elementMap.get(selector);
    },
    querySelectorAll() { return []; }
  };
  const storage = new Map<string, string>();
  const localStorage = {
    getItem(k: string) { return storage.get(k) ?? null; },
    setItem(k: string, v: string) { storage.set(k, String(v)); }
  };
  const requests: string[] = [];
  const fetchHandlers: Record<string, () => any> = {
    '/api/me': () => ({ login: true }),
    '/api/notifications': () => ({ unread_count: 0, items: [] })
  };
  const fetch = async (path: string) => {
    requests.push(path);
    const base = path.split('?')[0];
    const handler = fetchHandlers[base] || fetchHandlers[path];
    if (!handler) throw Error('Unexpected request ' + path);
    return { ok: true, json: async () => handler() };
  };
  const context: any = {
    document,
    window: { addEventListener() {} },
    fetch,
    location: { hash: '' },
    URLSearchParams,
    BigInt,
    Intl,
    localStorage,
    crypto: { randomUUID: () => 'test-key' },
    alert() {},
    confirm: () => true
  };
  return { context, app, requests, fetchHandlers };
}

async function load(context: any) {
  const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  runInNewContext(source, context);
  // init() fires at the bottom of app.js and only suspends at its first `await`; let it settle.
  await new Promise(resolve => setImmediate(resolve));
}

test('dashboardPartnerColor keys off ownerPartyId, not the logged-in user id (Step 0 fix)', async () => {
  const { context } = makeContext();
  await load(context);
  runInNewContext(
    "state.me = { ownerId: 'employee-user-id', ownerPartyId: 'owner-party-id', username: 'emp', role: 'EMPLOYEE', allowedPages: [] };",
    context
  );
  const ownerColor = runInNewContext("dashboardPartnerColor({ partyId: 'owner-party-id', name: 'Random Partner' })", context);
  assert.equal(ownerColor, '#286c55', 'a row for the owner party gets the owner highlight color');
  const employeeRowColor = runInNewContext("dashboardPartnerColor({ partyId: 'employee-user-id', name: 'Random Partner' })", context);
  assert.notEqual(
    employeeRowColor, '#286c55',
    'a row matching only the logged-in user id (old ownerId bug), not the owner party id, must not get the owner color'
  );
});

test('nav links are gated by allowedPages/role; ADMIN always sees everything plus Employees', async () => {
  const { context, app } = makeContext();
  await load(context);

  runInNewContext("state.me = { username: 'emp', role: 'EMPLOYEE', allowedPages: ['loans','parties'] };", context);
  runInNewContext("shell('loans', '<div>content</div>', 'Loans')", context);
  let nav = app.innerHTML.match(/<nav class="nav"[^>]*>([\s\S]*?)<\/nav>/)?.[1] || '';
  assert.ok(nav.includes('All Loans'), 'loans page is allowed');
  assert.ok(nav.includes('Add Loan'), 'Add Loan is also gated by the loans page key');
  assert.ok(nav.includes('Borrowers & Partners'), 'parties page is allowed');
  assert.ok(!nav.includes('Dashboard'), 'business_dashboard not allowed -> no Dashboard link');
  assert.ok(!nav.includes('Cheque Schedule'), 'cheques not allowed -> no cheque links');
  assert.ok(!nav.includes('Cash Activity'), 'cash not allowed -> no cash link');
  assert.ok(!nav.includes('Employees'), 'non-admin never sees the Employees link');

  runInNewContext("state.me = { username: 'admin', role: 'ADMIN', allowedPages: [] };", context);
  runInNewContext("shell('business', '<div>content</div>', 'Dashboard')", context);
  nav = app.innerHTML.match(/<nav class="nav"[^>]*>([\s\S]*?)<\/nav>/)?.[1] || '';
  assert.ok(nav.includes('Dashboard'));
  assert.ok(nav.includes('Cheque Schedule'));
  assert.ok(nav.includes('Cash Activity'));
  assert.ok(nav.includes('Employees'), 'ADMIN role sees the admin Employees link regardless of allowedPages');
});

test('renderAdminEmployees lists employees, offers a PageKey checkbox per page on the invite form, and a revoke button per active row', async () => {
  const { context, app, fetchHandlers } = makeContext();
  fetchHandlers['/api/admin/employees'] = () => ([
    { id: 'emp-1', email: 'alice@example.com', username: 'alice', role: 'EMPLOYEE', allowedPages: ['loans', 'parties'], allowedActions: [], revokedAt: null },
    { id: 'emp-2', email: 'bob@example.com', username: 'bob', role: 'EMPLOYEE', allowedPages: ['cheques'], allowedActions: [], revokedAt: '2026-01-01T00:00:00.000Z' }
  ]);
  await load(context);
  runInNewContext("state.me = { username: 'admin', role: 'ADMIN', allowedPages: [] };", context);
  await runInNewContext('renderAdminEmployees()', context);

  assert.ok(app.innerHTML.includes('alice@example.com'), 'active employee is listed');
  assert.ok(app.innerHTML.includes('bob@example.com'), 'revoked employee is still listed');
  assert.ok(app.innerHTML.includes('id="inviteEmployeeForm"'), 'invite form is present');
  assert.ok(app.innerHTML.includes('name="allowedPages" value="business_dashboard"'), 'invite form has a checkbox per PageKey');
  assert.ok(app.innerHTML.includes('name="allowedPages" value="cash"'));
  assert.ok(!app.innerHTML.includes('name="allowedPages" value="admin"'), 'admin is never an offerable PageKey for employees');
  assert.ok(app.innerHTML.includes('employee-revoke" data-id="emp-1"'), 'active employee gets a revoke button');
  assert.ok(!app.innerHTML.includes('employee-revoke" data-id="emp-2"'), 'already-revoked employee has no revoke button');
  assert.ok(app.innerHTML.includes('Revoked'), 'revoked employee is shown as revoked');
});

test('route() only renders #/admin/employees for ADMIN, bouncing everyone else to the dashboard', async () => {
  const { context, app, fetchHandlers } = makeContext();
  fetchHandlers['/api/admin/employees'] = () => ([]);
  fetchHandlers['/api/dashboard/business'] = () => { throw Error('non-admin should never reach the business dashboard fetch in this test'); };
  await load(context);

  runInNewContext("state.me = { username: 'emp', role: 'EMPLOYEE', allowedPages: [] };", context);
  context.location.hash = '#/admin/employees';
  await runInNewContext('route()', context);
  assert.equal(context.location.hash, '#/business', 'non-admin navigating to the admin page is redirected');

  runInNewContext("state.me = { username: 'admin', role: 'ADMIN', allowedPages: [] };", context);
  context.location.hash = '#/admin/employees';
  await runInNewContext('route()', context);
  assert.ok(app.innerHTML.includes('id="inviteEmployeeForm"'), 'admin reaches the employees page');
});
