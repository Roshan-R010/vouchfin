import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// Runs public/app.js in a vm with a small fake DOM (same approach as the other *-ui tests).
// Elements registered in `elements` are returned by document.querySelector, so a test can stand in for a form.

function fakeInput(name: string, value = '', checked = false) {
  return { name, value, checked, onchange: null as any };
}

function makeForm(name: string, ticked: Record<string, boolean>) {
  const nameInput = fakeInput('businessName', name);
  const boxes = ['solo', 'joint', 'through'].map(v => ({ ...fakeInput('loanType', v, !!ticked[v]), value: v }));
  const box = { textContent: '' };
  const form: any = {
    onsubmit: null,
    querySelector(sel: string) { if (sel === '[name="businessName"]') return nameInput; if (sel === '.form-error') return box; return null; },
    querySelectorAll(sel: string) { return sel === 'input[name="loanType"]' ? boxes : []; }
  };
  return { form, nameInput, boxes, box };
}

function makeContext(me: any) {
  const app = { innerHTML: '' };
  const elements = new Map<string, any>();
  const document = {
    body: null,
    createElement() { return { classList: { add() {}, remove() {} }, setAttribute() {}, append() {}, remove() {} }; },
    querySelector(sel: string) { if (sel === '#app') return app; return elements.get(sel) || null; },
    querySelectorAll() { return []; }
  };
  const storage = new Map<string, string>();
  const calls: Array<{ path: string; method?: string; body?: any }> = [];
  const handlers: Record<string, (opts: any) => any> = {
    '/api/me': () => me,
    '/api/notifications': () => ({ unread_count: 0, items: [] }),
    '/api/settings': (opts: any) => ({ configured: true, ...JSON.parse(opts.body || '{}') }),
    '/api/dashboard/business': () => { throw Error('dashboard not needed in this test'); }
  };
  const fetch = async (path: string, opts: any = {}) => {
    calls.push({ path, method: opts.method, body: opts.body ? JSON.parse(opts.body) : undefined });
    const handler = handlers[path.split('?')[0]];
    if (!handler) throw Error('Unexpected request ' + path);
    return { ok: true, json: async () => handler(opts) };
  };
  const context: any = {
    document, fetch, URLSearchParams, BigInt, Intl,
    window: { addEventListener() {} },
    location: { hash: '' },
    localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000000' },
    alert() {}, confirm: () => true
  };
  return { context, app, elements, calls, handlers };
}

async function load(context: any) {
  runInNewContext(readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'), context);
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
}

const owner = (extra: any = {}) => ({ username: 'owner', role: 'OWNER', allowedPages: [], allowedActions: [], csrf: 'c', ...extra });

test('not set up: the Owner gets the setup screen with every loan type ticked, not the dashboard', async () => {
  const { context, app } = makeContext(owner({ businessConfigured: false, businessName: '', loanTypes: { solo: true, joint: true, through: true } }));
  await load(context);
  assert.ok(app.innerHTML.includes('id="businessSettingsForm"'), 'setup form shown');
  assert.ok(app.innerHTML.includes('name="businessName"'), 'business name field');
  for (const type of ['solo', 'joint', 'through']) assert.match(app.innerHTML, new RegExp(`name="loanType" value="${type}" checked`), type + ' ticked by default');
  assert.match(app.innerHTML, />Next</, 'Next button');
});

test('not set up: an Employee is told to ask the owner', async () => {
  const { context, app } = makeContext({ username: 'emp', role: 'EMPLOYEE', allowedPages: ['loans'], businessConfigured: false });
  await load(context);
  assert.ok(app.innerHTML.includes('Your business is not set up yet. Ask the owner.'));
  assert.ok(!app.innerHTML.includes('businessSettingsForm'), 'no form for an Employee');
});

test('a fake /api/me without businessConfigured (older tests, older server) does not show setup', async () => {
  const { context, app } = makeContext(owner());
  context.location.hash = '#/nowhere-real';
  await load(context);
  assert.ok(!app.innerHTML.includes('businessSettingsForm'));
});

test('setup form: the last ticked type cannot be unticked, and Next sends name + types, then opens the dashboard', async () => {
  const { context, elements, calls } = makeContext(owner({ businessConfigured: false }));
  await load(context);
  const { form, boxes, box } = makeForm('  Sri Lakshmi Finance ', { solo: true, joint: false, through: false });
  elements.set('#businessSettingsForm', form);
  runInNewContext('wireSettingsForm(document.querySelector("#businessSettingsForm"), async()=>{ location.hash = "#/business"; })', context);

  // unticking Solo (the only one left) puts the tick back
  boxes[0].checked = false;
  boxes[0].onchange({ target: boxes[0] });
  assert.equal(boxes[0].checked, true, 'last type stays ticked');
  assert.match(box.textContent, /at least one loan type/i);

  // even if all end up unticked, submit refuses without calling the server
  boxes.forEach(b => { b.checked = false; });
  await form.onsubmit({ preventDefault() {} });
  assert.ok(!calls.some(c => c.method === 'PUT'), 'nothing sent with no type ticked');

  boxes[0].checked = true; boxes[2].checked = true;
  await form.onsubmit({ preventDefault() {} });
  const put = calls.find(c => c.path === '/api/settings' && c.method === 'PUT');
  assert.deepEqual(put?.body, { businessName: 'Sri Lakshmi Finance', loanTypes: { solo: true, joint: false, through: true } });
  assert.equal(context.location.hash, '#/business');
  const me = runInNewContext('state.me', context);
  assert.deepEqual([me.businessConfigured, me.businessName, me.loanTypes.joint], [true, 'Sri Lakshmi Finance', false], 'state.me follows the saved settings');
});

test('setup form: an empty name is refused before any request', async () => {
  const { context, elements, calls } = makeContext(owner({ businessConfigured: false }));
  await load(context);
  const { form, box } = makeForm('   ', { solo: true, joint: true, through: true });
  elements.set('#businessSettingsForm', form);
  runInNewContext('wireSettingsForm(document.querySelector("#businessSettingsForm"), async()=>{})', context);
  await form.onsubmit({ preventDefault() {} });
  assert.match(box.textContent, /business name/i);
  assert.ok(!calls.some(c => c.method === 'PUT'));
});

test('header shows the business name; everyone can reach Settings, which holds Sign out', async () => {
  const { context, app } = makeContext(owner({ businessConfigured: true, businessName: 'Sri Lakshmi Finance' }));
  await load(context);
  runInNewContext("state.me = { username: 'owner', role: 'OWNER', allowedPages: [], businessConfigured: true, businessName: 'Sri Lakshmi Finance <b>' }; shell('business', '<div>x</div>', 'Dashboard')", context);
  assert.ok(app.innerHTML.includes('<strong>Sri Lakshmi Finance &lt;b&gt;</strong>'), 'name shown, escaped');
  assert.ok(app.innerHTML.includes('href="#/settings"'), 'Owner reaches Settings');
  runInNewContext("state.me = { username: 'emp', role: 'EMPLOYEE', allowedPages: ['loans','parties'], businessName: 'Sri Lakshmi Finance' }; shell('loans', '<div>x</div>', 'Loans')", context);
  assert.ok(app.innerHTML.includes('href="#/settings"'), 'so does an Employee: Sign out lives in there');
  assert.ok(!app.innerHTML.includes('href="#/admin/employees"'), 'but not the team page');
});

test('#/settings holds the business form for Owner/Admin, and only the account section for an Employee', async () => {
  const { context, app } = makeContext(owner({ businessConfigured: true, businessName: 'Old Name', loanTypes: { solo: true, joint: false, through: true } }));
  await load(context);
  runInNewContext("state.me = { username: 'a', role: 'ADMIN', allowedPages: [], businessConfigured: true, businessName: 'Old Name', loanTypes: { solo: true, joint: false, through: true } }", context);
  context.location.hash = '#/settings';
  await runInNewContext('route()', context);
  assert.ok(app.innerHTML.includes('id="businessSettingsForm"'));
  assert.ok(app.innerHTML.includes('value="Old Name"'));
  assert.match(app.innerHTML, /value="joint">/, 'Joint not ticked');
  assert.match(app.innerHTML, /value="through" checked/);
  assert.match(app.innerHTML, />Save</);

  assert.ok(app.innerHTML.includes('href="#/admin/employees"'), 'and the way into the team page');
  assert.ok(app.innerHTML.includes('id="logout"'), 'and Sign out');

  runInNewContext("state.me = { username: 'e', role: 'EMPLOYEE', allowedPages: ['loans'], businessConfigured: true }", context);
  context.location.hash = '#/settings';
  await runInNewContext('route()', context);
  assert.equal(context.location.hash, '#/settings', 'an Employee is no longer turned away');
  assert.ok(!app.innerHTML.includes('id="businessSettingsForm"'), 'but gets no business form');
  assert.ok(!app.innerHTML.includes('href="#/admin/employees"'), 'and no team page');
  assert.ok(app.innerHTML.includes('id="logout"'), 'only the account section, so they can sign out');
});

test('Add Loan hides switched-off loan types and never leaves one selected', async () => {
  const { context } = makeContext(owner({ businessConfigured: true }));
  await load(context);
  const radio = (value: string, checked: boolean) => { const label: any = { hidden: false }; label.classList = { toggle: (cls: string, force: boolean) => { if (cls === 'hide') label.hidden = force; } }; return { value, checked, label, closest: () => label }; };
  const radios = [radio('solo', true), radio('joint', false), radio('external', false)];
  const form = { querySelectorAll: (sel: string) => sel === 'input[name="accountType"]' ? radios : [] };
  let changed = 0;
  context.testForm = form; context.onTypeChange = () => { changed++; };

  runInNewContext("state.me.loanTypes = { solo: true, joint: false, through: true }; applyLoanTypeSettings(testForm, onTypeChange)", context);
  assert.deepEqual(radios.map(r => r.label.hidden), [false, true, false], 'Joint hidden');
  assert.equal(changed, 0, 'selection untouched while Solo is on');

  runInNewContext("state.me.loanTypes = { solo: false, joint: false, through: true }; applyLoanTypeSettings(testForm, onTypeChange)", context);
  assert.deepEqual(radios.map(r => r.label.hidden), [true, true, false]);
  assert.deepEqual(radios.map(r => r.checked), [false, false, true], 'Through selected instead of hidden Solo');
  assert.equal(changed, 1, 'form re-laid out once');

  runInNewContext("delete state.me.loanTypes; applyLoanTypeSettings(testForm, onTypeChange)", context);
  assert.deepEqual(radios.map(r => r.label.hidden), [false, false, false], 'no settings: everything shown');
});
