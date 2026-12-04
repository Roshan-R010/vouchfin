import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';

const appCode = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

function boot(hash: string, responses: Record<string, unknown>) {
  const app = { innerHTML: '' };
  const elements = new Map<string, any>();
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
    document: { querySelector: get, querySelectorAll: () => [], createElement: element },
    URLSearchParams, URL, crypto, setTimeout: () => 0, clearTimeout() {}, console,
    localStorage: { getItem: () => null, setItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { hash },
    window: { addEventListener() {} },
    fetch: async (path: string) => {
      const key = path.replace(/^\/api/, '');
      const data = key === '/me' ? { username: 'ayyappan', role: 'OWNER', csrf: 'c', ownerPartyId: 'owner' }
        : key === '/notifications' ? { unread_count: 0, items: [] }
        : responses[key.replace(/\?month=\d{4}-\d{2}$/, '')];
      if (data === undefined) throw new Error('Unhandled fetch: ' + path);
      return { ok: true, json: async () => data };
    },
  };
  runInNewContext(appCode, context);
  return { app, elements, context, run: () => runInNewContext('route()', context), init: () => runInNewContext('init()', context) };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

const event = (extra: Record<string, unknown>) => ({
  at: '2026-11-26T05:12:00.000Z', title: 'Cheque passed', who: 'XXX Traders', reference: 'LNNOV9-1', accountId: 'acc-1',
  amountPaise: 5000000, isMoney: true, isLoanAdded: false, undone: false, deleted: false, receivedOn: null, note: '', by: 'ayyappan', ...extra,
});

test('navbar shows Priyam Finance and an Activity link', async () => {
  const page = boot('#/audit', { '/audit': { month: '2026-11', events: [] } });
  await page.init();
  await settle();
  assert.ok(page.app.innerHTML.includes('<strong>Priyam Finance</strong>'));
  assert.ok(page.app.innerHTML.includes('<div class="brand-mark">PF</div>'));
  assert.ok(page.app.innerHTML.includes('href="#/audit" title="Activity"'));
});

test('activity groups by India day, totals only real money, and shows exact amounts and faded time', async () => {
  const page = boot('#/audit', {
    '/audit': { month: '2026-11', events: [
      event({}),
      event({ title: 'Payment received', who: 'Kumar & Co', amountPaise: 10000000, at: '2026-11-26T10:45:00.000Z' }),
      event({ undone: true, amountPaise: 999900 }),
      event({ deleted: true, amountPaise: 888800 }),
      event({ title: 'Loan added', who: 'Sri Mills', isMoney: false, isLoanAdded: true, amountPaise: 250000000 }),
      // 20:00 UTC on the 24th belongs to the 25th in India
      event({ title: 'Loan edited', who: 'Night Owl', isMoney: false, amountPaise: null, at: '2026-11-24T20:00:00.000Z' }),
    ] },
  });
  await page.init();
  await settle();
  const first = page.elements.get('#activityList').innerHTML;
  assert.ok(first.includes('XXX Traders') && !first.includes('Sri Mills') && !first.includes('Night Owl'), 'opens on money received');
  assert.ok(page.app.innerHTML.indexOf('id="activityMoney"') < page.app.innerHTML.indexOf('id="activityLoans"'));
  assert.ok(page.app.innerHTML.indexOf('id="activityLoans"') < page.app.innerHTML.indexOf('id="activityAll"'));
  page.elements.get('#activityAll').onclick();
  const html = page.elements.get('#activityList').innerHTML;
  assert.equal(html.match(/class="activity-day"/g)?.length, 2);
  assert.ok(html.includes('26 NOV 26') && html.includes('25 NOV 26'));
  assert.ok(html.indexOf('26 NOV 26') < html.indexOf('25 NOV 26'), 'newest day first');
  assert.ok(html.indexOf('Kumar &amp; Co') < html.indexOf('XXX Traders'), 'newest entry first');
  assert.ok(html.includes('Received ₹1,50,000.00'));
  assert.ok(html.includes('₹25,00,000.00'));
  assert.ok(/class="activity-time">10:42\s?am</i.test(html), html);
  assert.ok(html.includes('is-undone'));
  assert.ok(html.includes('(removed since)'));
  assert.ok(html.includes('href="#/loans/acc-1"'));

  page.elements.get('#activityMoney').onclick();
  const money = page.elements.get('#activityList').innerHTML;
  assert.ok(!money.includes('Sri Mills') && !money.includes('Night Owl'));
  assert.ok(money.includes('XXX Traders'));
});

test('activity Loans added view lists only added loans, with a count and total per day', async () => {
  const page = boot('#/audit', {
    '/audit': { month: '2026-11', events: [
      event({}),
      event({ title: 'Loan added', who: 'Sri Mills', isMoney: false, isLoanAdded: true, amountPaise: 250000000 }),
      event({ title: 'Loan added', who: 'Kumar & Co', isMoney: false, isLoanAdded: true, amountPaise: 100000000, at: '2026-11-26T06:00:00.000Z' }),
      event({ title: 'Loan added', who: 'Gone Ltd', isMoney: false, isLoanAdded: true, deleted: true, amountPaise: 70000000, at: '2026-11-26T07:00:00.000Z' }),
      event({ title: 'Loan edited', who: 'Night Owl', isMoney: false, amountPaise: null }),
    ] },
  });
  await page.init();
  await settle();
  page.elements.get('#activityLoans').onclick();
  const html = page.elements.get('#activityList').innerHTML;
  assert.ok(html.includes('Sri Mills') && html.includes('Kumar &amp; Co') && html.includes('Gone Ltd'));
  assert.ok(!html.includes('XXX Traders') && !html.includes('Night Owl'));
  assert.ok(html.includes('2 loans · ₹35,00,000.00'), html);
  assert.ok(html.includes('(removed since)'));
  assert.ok(!html.includes('Received'));
});

const loan = (extra: Record<string, unknown>) => ({
  id: 'l1', reference: 'LN-RUN', type: 'SOLO_SELF_MANAGED', face_paise: 300000000, collected_paise: 100000000, receipt_count: 1,
  status: 'ACTIVE', agreement_date: '2026-11-01', rate_text: '10', borrower_name: 'Sri Mills', missed_count: 0, ...extra,
});
const partyResponses = (loans: unknown[], late: unknown[], roles = 'BORROWER') => ({
  '/parties/p1': { record: { id: 'p1', name: 'Saravanan', roles, kind: 'PERSON', phone: '98765', active: true }, contacts: [], loans: [] },
  '/parties/p1/loans': { loans, late },
});

test('party page shows standing, full-amount totals, late payments and loans with running ones first', async () => {
  const page = boot('#/parties/p1', partyResponses([
    loan({ id: 'done', reference: 'LN-DONE', face_paise: 100000000, collected_paise: 100000000, agreement_date: '2026-11-20' }),
    loan({}),
    loan({ id: 'ext', reference: 'LN-EXT', type: 'EXTERNAL', face_paise: 200000000, collected_paise: 0, receipt_count: 0 }),
  ], [{ account_id: 'l1', reference: 'LN-RUN', due_date: '2026-11-12', due_paise: 5000000, bounced: true }]));
  await page.init();
  await settle();
  const html = page.app.innerHTML;
  assert.ok(html.includes('Saravanan'));
  assert.ok(html.includes('<span class="pill red">Late</span>'));
  const stats = page.elements.get('#partyStats').innerHTML;
  assert.ok(/Running loans[\s\S]*?>2</.test(stats));
  assert.ok(stats.includes('₹60,00,000.00'), 'loans total counts full amounts of every loan');
  assert.ok(stats.includes('₹20,00,000.00'), 'still to collect excludes finished and untracked loans');
  assert.ok(stats.includes('not tracked') && stats.includes('Late payments'));
  assert.ok(!html.includes('id="filterJoint"'), 'borrower pages have no type filter');
  assert.ok(html.includes('12 NOV 26') && html.includes('Cheque bounced'));
  assert.ok(html.includes('loans-page loan-list-view'));
  const rows = page.elements.get('#partyLoanRows').innerHTML;
  assert.ok(rows.indexOf('LN-RUN') < rows.indexOf('LN-DONE'), 'running loans come first');
  assert.ok(html.includes('delete-party-btn') && html.includes('href="#/parties?tab=borrowers&edit=p1"'));
});

test('party page badge: defaulted, on time, and no running loans', async () => {
  for (const [loans, badge] of [
    [[loan({ status: 'DEFAULTED' })], '<span class="pill red">Defaulted</span>'],
    [[loan({})], '<span class="pill green">On time</span>'],
    [[], '<span class="pill gray">No running loans</span>'],
  ] as const) {
    const page = boot('#/parties/p1', partyResponses([...loans], []));
    await page.init();
    await settle();
    assert.ok(page.app.innerHTML.includes(badge), badge);
  }
});

test('partner page has no late payments and filters by Joint or Through', async () => {
  const page = boot('#/parties/p1', partyResponses([
    loan({ reference: 'LN-SOLO', face_paise: 100000000, collected_paise: 0, party_net_paise: 8000000, party_profit_paise: 900000 }),
    loan({ id: 'j', reference: 'LN-JOINT', type: 'JOINT_SELF_MANAGED', face_paise: 200000000, collected_paise: 0, party_net_paise: 41500000, party_profit_paise: 8500000 }),
    loan({ id: 't', reference: 'LN-THROUGH', type: 'EXTERNAL', face_paise: 400000000, collected_paise: 0, party_net_paise: 0, party_profit_paise: 0 }),
  ], [{ account_id: 'j', reference: 'LN-JOINT', due_date: '2026-11-12', due_paise: 5000000, bounced: true }], 'INVESTOR'));
  await page.init();
  await settle();
  const rows = () => page.elements.get('#partyLoanRows').innerHTML;
  const stats = () => page.elements.get('#partyStats').innerHTML;
  assert.ok(!page.app.innerHTML.includes('Late') && !stats().includes('Late'));
  assert.ok(page.app.innerHTML.includes('<span class="pill green">Running</span>'));
  assert.match(page.app.innerHTML, /<h2>Their loans<\/h2><div class="party-filter"[^>]*><button[^>]*id="filterThrough"[\s\S]*?id="filterJoint"/, 'buttons sit beside the Their loans title');
  assert.ok(rows().includes('LN-SOLO') && rows().includes('LN-JOINT') && rows().includes('LN-THROUGH'));

  page.elements.get('#filterJoint').onclick();
  assert.ok(rows().includes('LN-JOINT') && !rows().includes('LN-SOLO') && !rows().includes('LN-THROUGH'));
  assert.ok(stats().includes('Amount invested') && stats().includes('₹4,15,000.00'), 'invested follows the filter');
  assert.ok(stats().includes('Profit') && stats().includes('₹85,000.00'));
  assert.ok(!stats().includes('Loans total') && !stats().includes('Still to collect'), 'partners see only their own money');

  page.elements.get('#filterThrough').onclick();
  assert.ok(rows().includes('LN-THROUGH') && !rows().includes('LN-JOINT'));

  page.elements.get('#filterThrough').onclick();
  assert.ok(stats().includes('₹4,95,000.00') && stats().includes('₹94,000.00'), 'all loans add up');
  assert.ok(rows().includes('LN-SOLO') && rows().includes('LN-JOINT') && rows().includes('LN-THROUGH'), 'clicking again shows all');
});

test('old directory links open the party page', async () => {
  const page = boot('#/parties?tab=partners&id=p1', { '/parties': [] });
  await page.init();
  assert.equal(page.context.location.hash, '#/parties/p1');
});

test('activity rows for removed records are struck out, and a nameless row shows its loan number once', async () => {
  const page = boot('#/audit', { '/audit': { month: '2026-11', events: [
    event({ deleted: true, who: '', accountId: null, reference: 'LNNOV1-1' }),
  ] } });
  await page.init();
  await settle();
  const html = page.elements.get('#activityList').innerHTML;
  assert.ok(html.includes('is-removed') && html.includes('(removed since)'));
  assert.ok(html.includes('<span>LNNOV1-1</span>') && !html.includes('—'));
});

test('an impossible month in the address falls back to the current month', async () => {
  const page = boot('#/audit?month=2026-13', { '/audit': { month: '2026-11', events: [] } });
  await page.init();
  await settle();
  assert.ok(page.app.innerHTML.includes('class="activity-page"'), page.app.innerHTML.slice(0, 200));
});

test('names with markup are escaped on the party and activity pages', async () => {
  const nasty = '<img src=x onerror=alert(1)>"\'';
  const party = boot('#/parties/p1', { '/parties/p1': { record: { id: 'p1', name: nasty, roles: 'INVESTOR', kind: 'PERSON', phone: nasty, notes: nasty }, contacts: [], loans: [] }, '/parties/p1/loans': { loans: [loan({ borrower_name: nasty, reference: nasty })], late: [] } });
  await party.init();
  await settle();
  assert.ok(!party.app.innerHTML.includes('<img') && !party.elements.get('#partyLoanRows').innerHTML.includes('<img'));
  const activity = boot('#/audit', { '/audit': { month: '2026-11', events: [event({ who: nasty, note: nasty, title: nasty })] } });
  await activity.init();
  await settle();
  assert.ok(!activity.elements.get('#activityList').innerHTML.includes('<img'));
});
