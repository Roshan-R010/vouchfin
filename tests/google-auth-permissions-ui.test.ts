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
  const calls: Array<{ path: string; method?: string; body?: string }> = [];
  const requests: string[] = [];
  const fetchHandlers: Record<string, () => any> = {
    '/api/me': () => ({ login: true }),
    '/api/notifications': () => ({ unread_count: 0, items: [] })
  };
  const fetch = async (path: string, options: any = {}) => {
    requests.push(path);
    calls.push({ path, method: options.method, body: options.body });
    const base = path.split('?')[0];
    const handler = fetchHandlers[base] || fetchHandlers[path];
    if (!handler) throw Error('Unexpected request ' + path + ' ' + (options.method || 'GET'));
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
  return { context, app, requests, calls, fetchHandlers };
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

test('nav links are gated by allowedPages/role; ADMIN and OWNER always see everything plus Employees', async () => {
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

const GROUPS = [
  { id: 'loans', label: 'Loans', description: 'd', pages: [{ key: 'loans', label: 'Loans' }], actions: [] },
  { id: 'sensitive', label: 'Sensitive actions', description: 'd', sensitive: true, pages: [], actions: [{ key: 'edit_finalized_records', label: 'Edit finalized' }] }
];
const person = (o: any) => ({ allowedPages: [], allowedActions: [], revokedAt: null, isYou: false, canManage: false, canEditRole: false, ...o });

test('Employees page shows a simple summary, one clean row per person, Add Employee, and Manage only where the viewer is allowed', async () => {
  const { context, app, fetchHandlers } = makeContext();
  fetchHandlers['/api/admin/employees'] = () => ({ groups: GROUPS, employees: [
    person({ id: 'own-1', name: 'owner', email: 'owner@example.com', role: 'OWNER' }),
    person({ id: 'adm-1', name: 'roshan', email: 'roshan@example.com', role: 'ADMIN', isYou: true }),
    person({ id: 'emp-1', name: 'alice', email: 'alice@example.com', role: 'EMPLOYEE', canManage: true }),
    person({ id: 'emp-2', name: 'bob', email: 'bob@example.com', role: 'EMPLOYEE', revokedAt: '2026-01-01T00:00:00.000Z', canManage: true })
  ] });
  await load(context);
  runInNewContext("state.me = { username: 'roshan', role: 'ADMIN', allowedPages: [] };", context);
  await runInNewContext('renderAdminEmployees()', context);

  for (const email of ['owner@example.com', 'roshan@example.com', 'alice@example.com', 'bob@example.com']) assert.ok(app.innerHTML.includes(email), email + ' is listed');
  assert.ok(app.innerHTML.includes('id="addEmployee"'), 'Add Employee button');
  assert.ok(app.innerHTML.includes('team-manage" data-id="emp-1"'), 'Manage for a manageable employee');
  assert.ok(!app.innerHTML.includes('team-manage" data-id="own-1"'), 'no Manage button on the Owner');
  assert.ok(!app.innerHTML.includes('team-manage" data-id="adm-1"'), 'no Manage button on yourself');
  assert.ok(app.innerHTML.includes('>Owner<') && app.innerHTML.includes('>Admin<') && app.innerHTML.includes('>Employee<'), 'role labels');
  assert.ok(app.innerHTML.includes('Revoked'), 'revoked status shown');
  assert.ok(app.innerHTML.includes('team-summary'), 'summary strip');
  assert.ok(!app.innerHTML.includes('inviteEmployeeForm'), 'old invite form is gone');
});

test('a viewer who cannot manage anyone gets no Add Employee button', async () => {
  const { context, app, fetchHandlers } = makeContext();
  fetchHandlers['/api/admin/employees'] = () => ({ groups: GROUPS, employees: [person({ id: 'e1', name: 'me', email: 'me@example.com', role: 'EMPLOYEE', isYou: true })] });
  await load(context);
  runInNewContext("state.me = { username: 'me', role: 'EMPLOYEE', allowedPages: ['loans'] };", context);
  await runInNewContext('renderAdminEmployees()', context);
  assert.ok(!app.innerHTML.includes('id="addEmployee"'));
});

test('route() opens the Employees page for Owner, Admin, or an Employee granted Employee Management; everyone else is bounced', async () => {
  const { context, app, fetchHandlers } = makeContext();
  fetchHandlers['/api/admin/employees'] = () => ({ groups: GROUPS, employees: [] });
  fetchHandlers['/api/dashboard/business'] = () => { throw Error('should not be fetched in this test'); };
  await load(context);

  runInNewContext("state.me = { username: 'emp', role: 'EMPLOYEE', allowedPages: ['loans'] };", context);
  context.location.hash = '#/admin/employees';
  await runInNewContext('route()', context);
  assert.equal(context.location.hash, '#/business', 'a plain employee is redirected');

  for (const me of ["{ username: 'a', role: 'ADMIN', allowedPages: [] }", "{ username: 'o', role: 'OWNER', allowedPages: [] }", "{ username: 'm', role: 'EMPLOYEE', allowedPages: ['employees'] }"]) {
    app.innerHTML = '';
    runInNewContext(`state.me = ${me};`, context);
    context.location.hash = '#/admin/employees';
    await runInNewContext('route()', context);
    assert.ok(app.innerHTML.includes('team-page'), me + ' reaches the employees page');
  }
});
