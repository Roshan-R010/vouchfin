import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';

const appCode = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

function boot(hash: string, responses: Record<string, unknown>) {
  const app = { innerHTML: '' };
  const elements = new Map<string, any>();
  const fetched: string[] = [];
  const element = (): any => ({
    value: '', innerHTML: '', textContent: '', classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    setAttribute() {}, getAttribute: () => null, addEventListener() {}, append() {}, scrollIntoView() {},
    querySelector: () => element(), querySelectorAll: () => [],
  });
  const get = (selector: string) => {
    if (selector === '#app') return app;
    if (!elements.has(selector)) elements.set(selector, element());
    return elements.get(selector);
  };
  const context: any = {
    document: { querySelector: get, getElementById: (id: string) => get('#' + id), querySelectorAll: () => [], createElement: element, body: { appendChild() {} } },
    URLSearchParams, URL, crypto, setTimeout: () => 0, clearTimeout() {}, console, Intl,
    localStorage: { getItem: () => null, setItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { hash },
    window: { addEventListener() {} },
    alert() {}, confirm: () => true,
    fetch: async (path: string) => {
      fetched.push(path);
      const key = path.replace(/^\/api/, '');
      const data = key === '/me' ? { username: 'ayyappan', role: 'OWNER', csrf: 'c', ownerPartyId: 'owner' }
        : responses[key] ?? responses[key.split('?')[0]];
      if (data === undefined) throw new Error('Unhandled fetch: ' + path);
      return { ok: true, json: async () => data };
    },
  };
  runInNewContext(appCode, context);
  return { app, elements, fetched, init: () => runInNewContext('init()', context), run: () => runInNewContext('route()', context) };
}
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };

const group = (count: number, amount: number) => ({ count, amount });
const business = {
  '/dashboard/business': { today: '2026-11-09', yesterday: '2026-11-08', weekEnd: '2026-11-16',
    metrics: { today: group(0, 0), yesterday: group(0, 0), olderPending: group(2, 2000000), late: group(1, 500000), followup: group(3, 2500000), upcoming: group(0, 0) } },
  '/cash': { started: true, managed: 0, personal: 0, partnerHeld: 0, activity: [] },
  '/dashboard/collections-forecast': { days: Array.from({ length: 10 }, (_, i) => ({ date: `2026-11-${String(10 + i).padStart(2, '0')}`, total: 0, pdf: 0 })), grandTotal: 0 },
  '/dashboard/business/analytics': { period: { mode: 'current', start: '2026-11-01', end: '2026-11-30', chartStart: '2025-12-01', chartEnd: '2026-11-30', label: 'Current month' },
    totals: { count: 0, net: 0, profit: 0, face: 0 }, monthly: [], partners: [], forecast: [], forecastTotals: { realized: 0, atRisk: 0, future: 0 } },
};

test('no bell, no bounce reminders: the business dashboard counts Late cheques with no new date', async () => {
  const page = boot('#/business', business);
  await page.init();
  await settle();
  const html = page.app.innerHTML;
  assert.ok(!html.includes('notifBell') && !html.includes('notif-badge'), 'bell is gone');
  assert.ok(!html.includes('Bounce Reminders') && !html.includes('ounce'), 'no Bounced wording left');
  assert.ok(!page.fetched.some(p => p.includes('/notifications') || p.includes('/bounce-reminders')), 'reminder APIs are not called');
  assert.ok(html.includes('Late and unresolved'));
  assert.ok(html.includes('1 late (no new date) · 2 older pending'));
});

test('directory shows a Late Cheques column', async () => {
  const page = boot('#/parties', { '/parties': [{ id: 'p1', name: 'Ram Kumar', phone: '98765', roles: 'BORROWER', kind: 'PERSON', active: true, loan_count: 2, late_cheque_count: 3 }] });
  await page.init();
  await settle();
  const html = page.app.innerHTML;
  assert.ok(html.includes('Late Cheques'));
  assert.ok(html.includes('data-label="Late"><span class="pill red">3</span>'));
});

test('borrower page counts every Late cheque and lists loan, dates and outcome', async () => {
  const page = boot('#/parties/p1', {
    '/parties/p1': { record: { id: 'p1', name: 'Saravanan', roles: 'BORROWER', kind: 'PERSON', phone: '98765', active: true }, contacts: [] },
    '/parties/p1/loans': { loans: [], late: [], lateCheques: [
      { account_id: 'l1', reference: 'LN-ONE', cheque_date: '2026-11-05', late_marked_on: '2026-11-06', new_date: '2026-11-12', amount_paise: 500000, outcome: 'PAID' },
      { account_id: 'l1', reference: 'LN-ONE', cheque_date: '2026-11-19', late_marked_on: '2026-11-20', new_date: null, amount_paise: 500000, outcome: 'NO_DATE' },
    ] },
  });
  await page.init();
  await settle();
  const html = page.app.innerHTML;
  assert.ok(/Late cheques[\s\S]*?>2</.test(page.elements.get('#partyStats').innerHTML), 'count of Late cheques in the overview');
  assert.ok(html.includes('party-late-cheques'));
  for (const text of ['Cheque date', 'Marked late', 'New date', '5 NOV 26', '6 NOV 26', '12 NOV 26', 'Paid', 'No date yet', 'href="#/loans/l1"']) assert.ok(html.includes(text), text);
});

const cheque = (extra: Record<string, unknown>) => ({ id: 'c1', account_id: 'l1', reference: 'LN-T', borrower_name: 'Test Borrower', amount_paise: 1000000, scheduled_date: '2026-11-08', status: 'PENDING', ...extra });

test("Yesterday's cheques: Passed and Late (with an optional new date); a Late row reads Late", async () => {
  const rows = [cheque({}), cheque({ id: 'c2', borrower_name: 'Moved Borrower', status: 'LATE', late_new_date: '2026-11-15' })];
  const page = boot('#/cheques/yesterday', {
    '/cheques': { view: 'yesterday', date: '2026-11-08', endDate: '2026-11-08', today: '2026-11-09', rows, count: 2, amount: 2000000 },
  });
  await page.init();
  await settle();
  const html = page.app.innerHTML;
  assert.ok(html.includes('data-id="c1" data-status="PASSED"') && html.includes('data-id="c1" data-status="LATE"'));
  assert.ok(html.includes('class="late-form hide" data-id="c1"') && html.includes('class="late-date"') && html.includes('min="2026-11-09"'), 'optional new date, after the cheque date');
  assert.ok(html.includes('yesterday-status-late') && html.includes('Late → 15 NOV'));
  assert.ok(!html.includes('BOUNCED') && !html.includes('Bounced'));
});

test('Cheque Schedule page: a Late cheque stays on its old date, muted and not counted', async () => {
  const rows = [cheque({ scheduled_date: '2026-11-10' }), cheque({ id: 'c2', borrower_name: 'Moved Borrower', scheduled_date: '2026-11-10', status: 'LATE', late_new_date: null })];
  const page = boot('#/cheques/today?date=2026-11-10', {
    '/cheques': { view: 'today', date: '2026-11-10', endDate: '2026-11-10', today: '2026-11-09', rows, count: 1, amount: 1000000 },
  });
  await page.init();
  await settle();
  const html = page.app.innerHTML;
  assert.ok(html.includes('class="today-late-row"') && html.includes('Late · no date yet'));
  assert.ok(html.includes('<tr class="today-late-row" data-amount="0">'), 'not added to the search subtotal');
  assert.ok(html.includes('Showing 1 cheque'));
});
