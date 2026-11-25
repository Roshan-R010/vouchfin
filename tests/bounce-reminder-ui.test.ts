import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function makeContext(notifUnread = 3) {
  const app = { innerHTML: '' };
  const storage = new Map<string, string>();
  const localStorage = {
    getItem(k: string) { return storage.get(k) ?? null; },
    setItem(k: string, v: string) { storage.set(k, String(v)); }
  };

  const badgeEl = {
    textContent: '',
    _classes: new Set<string>(),
    classList: {
      add(c: string) { (this as any)._parent._classes.add(c); },
      remove(c: string) { (this as any)._parent._classes.delete(c); },
      contains(c: string) { return (this as any)._parent._classes.has(c); },
    },
  } as any;
  badgeEl.classList._parent = badgeEl;

  const bellEl = {
    onclick: null as any,
    _classes: new Set<string>(),
    classList: {
      add(c: string) { (this as any)._parent._classes.add(c); },
      remove(c: string) { (this as any)._parent._classes.delete(c); },
      contains(c: string) { return (this as any)._parent._classes.has(c); },
    },
    addEventListener(ev: string, fn: () => void) { (this as any)['_' + ev] = fn; }
  } as any;
  bellEl.classList._parent = bellEl;

  const elementMap = new Map<string, any>();
  const makeEl = (sel: string) => ({
    id: sel, value: '', textContent: '', innerHTML: '', disabled: false,
    classList: { toggle() { return false; }, add() {}, remove() {}, contains() { return false; } },
    setAttribute() {}, getAttribute() { return null; },
    addEventListener() {}, onclick: null,
    append() {}, replaceChildren() {}
  });

  const document = {
    createElement(id: string) { return makeEl(id); },
    getElementById(id: string) {
      if (id === 'app') return app;
      const sel = '#' + id;
      if (!elementMap.has(sel)) elementMap.set(sel, makeEl(id));
      return elementMap.get(sel);
    },
    querySelector(selector: string) {
      if (selector === '#app') return app;
      if (selector === '#notifBadge') return badgeEl;
      if (selector === '#notifBell') return bellEl;
      if (!elementMap.has(selector)) elementMap.set(selector, makeEl(selector));
      return elementMap.get(selector);
    },
    querySelectorAll() { return []; },
    body: { appendChild() {}, querySelector() { return null; }, removeChild() {} }
  };

  const fetch = async (path: string) => {
    let data: any;
    if (path === '/api/me') data = { username: 'test', ownerId: 'owner-1', csrf: 'csrf-1', role: 'OWNER' };
    else if (path === '/api/notifications') data = { unread_count: notifUnread, items: [] };
    else if (path === '/api/bounce-reminders') data = { pending: [], pending_count: 0 };
    else if (path === '/api/cash') data = { started: true, managed: 0, personal: 0, partnerHeld: 0, activity: [] };
    else if (path === '/api/dashboard/business') data = {
      today: '2026-11-09', yesterday: '2026-11-08', weekEnd: '2026-11-16',
      metrics: { today: { count: 0, amount: 0 }, yesterday: { count: 0, amount: 0 }, olderPending: { count: 0, amount: 0 }, bounced: { count: 0, amount: 0 }, followup: { count: 0, amount: 0 }, upcoming: { count: 0, amount: 0 } }
    };
    else if (path === '/api/dashboard/collections-forecast') data = { days: Array.from({ length: 10 }, (_, i) => ({ date: `2026-11-${String(10 + i).padStart(2, '0')}`, total: 0, pdf: 0 })), grandTotal: 0 }; // server always returns 10 days
    else if (path.startsWith('/api/dashboard/business/analytics?')) data = {
      period: { mode: 'current', start: '2026-11-01', end: '2026-11-30', chartStart: '2025-12-01', chartEnd: '2026-11-30', label: 'Current month' },
      totals: { count: 0, net: 0, profit: 0, face: 0 }, monthly: [], partners: [], forecast: [], forecastTotals: { realized: 0, atRisk: 0, future: 0 }
    };
    else data = {};
    return { ok: true, json: async () => data };
  };

  const context: any = {
    document, window: { addEventListener() {} }, fetch,
    location: { hash: '#/business' },
    URLSearchParams, BigInt, Intl, localStorage,
    crypto: { randomUUID: () => 'test-key' },
    alert() {}, confirm: () => true
  };
  return { app, context, badgeEl, bellEl };
}

test('notification bell renders in shell top-actions', async () => {
  const { app, context } = makeContext(3);
  const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  runInNewContext(source, context);
  await new Promise(resolve => setImmediate(resolve));

  assert.ok(app.innerHTML.includes('id="notifBell"'), 'notification bell rendered in shell');
  assert.ok(app.innerHTML.includes('id="notifBadge"'), 'notification badge rendered in shell');
  assert.ok(app.innerHTML.includes('notif-bell'), 'bell has notif-bell class');
});

test('notification badge hides when unread count is zero', async () => {
  const { app, context, badgeEl } = makeContext(0);
  const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  runInNewContext(source, context);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));

  assert.ok(badgeEl._classes.has('hide'), 'badge has hide class when unread_count is 0');
});

test('business dashboard shows Bounce Reminders button with pending count', async () => {
  const { app, context } = makeContext(0);
  // override bounce-reminders to return 2 pending
  const origFetch = context.fetch;
  context.fetch = async (path: string) => {
    if (path === '/api/bounce-reminders') return { ok: true, json: async () => ({ pending: [], pending_count: 2 }) };
    return origFetch(path);
  };
  const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  runInNewContext(source, context);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));

  assert.ok(app.innerHTML.includes('Bounce Reminders'), 'bounce reminders button text present');
  assert.ok(app.innerHTML.includes('(2)'), 'pending count shown in button');
});

test('borrowers table has Bounced Cheques column', async () => {
  const { app, context } = makeContext(0);
  context.location.hash = '#/parties';
  context.fetch = async (path: string) => {
    if (path === '/api/me') return { ok: true, json: async () => ({ username: 'test', ownerId: 'owner-1', csrf: 'csrf-1', role: 'OWNER' }) };
    if (path === '/api/parties') return { ok: true, json: async () => ([
      { id: 'p1', name: 'Ram Kumar', phone: '9876543210', roles: 'BORROWER', kind: 'PERSON', active: true, loan_count: 2, bounced_cheque_count: 3 }
    ]) };
    if (path === '/api/notifications') return { ok: true, json: async () => ({ unread_count: 0, items: [] }) };
    if (path === '/api/bounce-reminders') return { ok: true, json: async () => ({ pending: [], pending_count: 0 }) };
    return { ok: true, json: async () => ({}) };
  };
  const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  runInNewContext(source, context);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));

  assert.ok(app.innerHTML.includes('Bounced Cheques'), 'Bounced Cheques column header present');
  assert.ok(app.innerHTML.includes('>3<'), 'borrower bounce count 3 shown in row');
});

test('notification badge shows count when unread > 0', async () => {
  const { app, context, badgeEl } = makeContext(5);
  const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  runInNewContext(source, context);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));

  assert.ok(!badgeEl._classes.has('hide'), 'badge visible when unread > 0');
  assert.equal(badgeEl.textContent, '5', 'badge shows unread count');
});
