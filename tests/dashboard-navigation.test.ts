import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { chequeDepositPdf, expectedCollectionsPdf } from '../src/cheque-pdf.ts';

// two Through partners (any partner a loan goes through); keys are their party ids
const G = '11111111-1111-4111-8111-111111111111', T = '22222222-2222-4222-8222-222222222222';

test('cheque PDF groups the selected date range by scheduled date', () => {
  const pdf = chequeDepositPdf({ date: '2026-11-05', endDate: '2026-11-11', rows: [
    { scheduled_date: '2026-11-06', borrower_name: 'Second Day', borrower_phone: '2222222222', amount_paise: 20000000 },
    { scheduled_date: '2026-11-05', borrower_name: 'Test Borrower', borrower_phone: '9876543210', amount_paise: 100000000 },
    { scheduled_date: '2026-11-05', borrower_name: 'Same Day', borrower_phone: '1111111111', amount_paise: 10000000 }
  ], count: 3, amount: 130000000 }).toString('ascii');
  assert.match(pdf, /\(CHEQUE SCHEDULE NOV5-NOV11\)/);
  assert.match(pdf, /\(Total no of cheques: 3\)/);
  assert.doesNotMatch(pdf, /INR /, 'amounts carry no currency prefix');
  assert.match(pdf, /\(13,00,000.00\)/, 'grand total');
  assert.ok(pdf.indexOf('(Second Day)') < pdf.indexOf('(TOTAL)'));
  assert.doesNotMatch(pdf, /Phone Number/);
  assert.match(pdf, /Test Borrower/);
  assert.doesNotMatch(pdf, /9876543210/, 'no phone column');
  assert.ok(pdf.indexOf('5 NOV 26') < pdf.indexOf('Test Borrower'));
  assert.ok(pdf.indexOf('Test Borrower') < pdf.indexOf('Same Day'));
  assert.ok(pdf.indexOf('Same Day') < pdf.indexOf('6 NOV 26'));
  assert.ok(pdf.indexOf('6 NOV 26') < pdf.indexOf('Second Day'));
  assert.doesNotMatch(pdf, /Loan Ref/);
});

test('cheque schedule PDF: S.No and installment n|N rows, headings once, a note only when marked cheques are skipped', () => {
  const rows = [{ scheduled_date: '2026-11-05', borrower_name: 'Open Borrower', amount_paise: 100000, sequence_no: 3, installment_count: 10 }];
  const all = chequeDepositPdf({ view: 'schedule', date: '2026-11-05', endDate: '2026-11-05', rows, count: 1, amount: 100000 }).toString('ascii');
  assert.match(all, /\(CHEQUE SCHEDULE NOV5\)/);
  assert.match(all, /\(S.No\)/);
  assert.match(all, /\(3\|10\)/);
  assert.doesNotMatch(all, /\(Status\)|\(Pending\)/);
  assert.doesNotMatch(all, /marked are skipped/);
  const worklist = chequeDepositPdf({ view: 'today', date: '2026-11-05', endDate: '2026-11-05', rows, count: 1, amount: 100000 }).toString('ascii');
  assert.match(worklist, /\(CHEQUE SCHEDULE NOV5\)/);
  assert.match(worklist, /Cheques marked are skipped/);
  // many rows run onto more pages, but the title and column headings appear once
  const many = Array.from({ length: 80 }, (_, i) => ({ scheduled_date: i < 40 ? '2026-11-05' : '2026-11-06', borrower_name: `Party ${i + 1}`, amount_paise: 100000 }));
  const long = chequeDepositPdf({ view: 'schedule', date: '2026-11-05', endDate: '2026-11-06', rows: many, count: 80, amount: 8000000 }).toString('ascii');
  assert.match(long, /\/Count [2-9]/);
  assert.equal(long.split('(CHEQUE SCHEDULE').length - 1, 1);
  assert.equal(long.split('(Party Name)').length - 1, 1);
  assert.match(long, /\(80\)/, 'S.No runs across the whole report');
});

test('cheque schedule PDF lists a Late cheque on its old date, marked, without counting it', () => {
  const rows = [
    { scheduled_date: '2026-11-05', borrower_name: 'Late Moved', amount_paise: 7000000, sequence_no: 2, installment_count: 6, status: 'LATE', late_new_date: '2026-11-12' },
    { scheduled_date: '2026-11-05', borrower_name: 'Late Waiting', amount_paise: 3000000, sequence_no: 1, installment_count: 4, status: 'LATE', late_new_date: null },
    { scheduled_date: '2026-11-05', borrower_name: 'On Time', amount_paise: 10000000, sequence_no: 3, installment_count: 10, status: 'PENDING' }
  ];
  const pdf = chequeDepositPdf({ view: 'schedule', date: '2026-11-05', endDate: '2026-11-05', rows, count: 1, amount: 10000000 }).toString('ascii');
  assert.match(pdf, /\(Late Moved\)/);
  assert.match(pdf, /\(Late -> 12 NOV\)/);
  assert.match(pdf, /\(Late - no date yet\)/);
  assert.match(pdf, /\(Total no of cheques: 1\)/);
  assert.match(pdf, /\(5 NOV 26  \|  1 cheque\)/, 'day count leaves Late rows out');
  assert.equal(pdf.split('(1,00,000.00)').length - 1, 3, 'row, day total and TOTAL: only the on-time cheque');
  assert.ok(pdf.includes('(1) Tj') && !pdf.includes('(2) Tj') && !pdf.includes('(3) Tj'), 'Late rows take no S.No');
});

test('expected collections PDF groups by date, then Solo/Joint, then each Through partner, with day totals', () => {
  const agentRow = { due_date: '2026-12-03', borrower_name: 'Through Borrower', amount_paise: 5000000, sequence_no: 4, installment_count: 10 };
  const ownRow = { due_date: '2026-12-03', borrower_name: 'Own Borrower', amount_paise: 2000000, sequence_no: 3, installment_count: 5 };
  const laterRow = { due_date: '2026-12-05', borrower_name: 'Pool Borrower', amount_paise: 1000000, sequence_no: 1, installment_count: 8 };
  const pdf = expectedCollectionsPdf({ date: '2026-12-01', endDate: '2026-12-07', count: 3, amount: 8000000, sections: [
    { key: 'self', label: 'Solo / Joint', rows: [ownRow], count: 1, amount: 2000000 },
    { key: G, label: 'Agent One', rows: [agentRow], count: 1, amount: 5000000 },
    { key: T, label: 'Agent Two', rows: [laterRow], count: 1, amount: 1000000 }
  ] }).toString('ascii');
  assert.ok(pdf.startsWith('%PDF'));
  const at = (text: string) => { const i = pdf.indexOf(text); assert.ok(i >= 0, text); return i; };
  assert.ok(at('(3 DEC 26)') < at('(Solo / Joint)'));
  assert.ok(at('(Solo / Joint)') < at('(Own Borrower)'));
  assert.ok(at('(Own Borrower)') < at('(Agent One)'));
  assert.ok(at('(Agent One)') < at('(Through Borrower)'));
  assert.ok(at('(Through Borrower)') < at('(Total)'));
  assert.ok(at('(Total)') < at('(5 DEC 26)'));
  assert.ok(at('(5 DEC 26)') < at('(Pool Borrower)'));
  assert.match(pdf, /\(3\|5\) Tj/);
  assert.match(pdf, /\(4\|10\) Tj/);
  assert.match(pdf, /\(INR 70,000\.00\) Tj/, 'day total for 3 Dec');
  assert.match(pdf, /Grand total/);
  assert.match(pdf, /\(INR 80,000\.00\) Tj/);
  assert.doesNotMatch(pdf, /Phone/);
  assert.doesNotMatch(pdf, /Yet to collect/, 'no block when nothing is left over');

  // Part-paid earlier and still short: listed after the grand total, not added to it
  const withLeftover = expectedCollectionsPdf({ date: '2026-12-01', endDate: '2026-12-07', count: 1, amount: 2000000,
    sections: [{ key: 'self', label: 'Solo / Joint', rows: [ownRow], count: 1, amount: 2000000 }],
    yetToCollect: { rows: [{ ...ownRow, sequence_no: 2, due_date: '2026-11-20', amount_paise: 1200000, part_paid_paise: 800000, section: 'self' }], count: 1, amount: 1200000 } }).toString('ascii');
  const from = (text: string) => { const i = withLeftover.indexOf(text); assert.ok(i >= 0, text); return i; };
  assert.ok(from('Grand total') < from('Yet to collect - not included in the total'));
  assert.ok(from('Yet to collect - not included in the total') < from('(INR 12,000.00) Tj'));
  assert.match(withLeftover, /due 20 NOV 26 \| INR 8,000\.00 paid/);
  assert.match(withLeftover, /\(INR 20,000\.00\) Tj/, 'grand total unchanged');
  assert.match(expectedCollectionsPdf({ date: '2026-12-01', endDate: '2026-12-01', count: 0, amount: 0, sections: [] }).toString('ascii'), /Nothing due in these dates/);
});

test('dashboard cards navigate to cheque views and today has no result actions', async () => {
  const app = { innerHTML: '' };
  const today = '2026-11-05';
  const metrics = {
    today: { count: 1, amount: 10000000 },       // ₹1,00,000 -> ₹1L
    yesterday: { count: 1, amount: 100000000 },   // ₹10,00,000 -> ₹10L
    olderPending: { count: 2, amount: 20000000 }, // ₹2,00,000 -> ₹2L
    late: { count: 1, amount: 5000000 },       // ₹50,000 -> ₹0.5L
    followup: { count: 3, amount: 25000000 },     // ₹2,50,000 -> ₹2.5L
    upcoming: { count: 4, amount: 1000000000 }    // ₹1,00,00,000 -> ₹1Cr
  };
  const cheque = {
    id: 'test-cheque',
    loan_id: 'test-loan',
    reference: 'LN-TEST',
    borrower_name: 'Test Borrower',
    borrower_phone: '9876543210',
    amount_paise: 100000000,
    scheduled_date: today,
    status: 'PENDING'
  };
  const laterCheque = { ...cheque, id: 'later-cheque', borrower_name: 'Later Borrower', scheduled_date: '2026-11-07', amount_paise: 50000000 };
  const passedCheque = { ...cheque, id: 'passed-cheque', borrower_name: 'Passed Borrower', status: 'PASSED' };
  const lateCheque = { ...cheque, id: 'late-cheque', borrower_name: 'Late Borrower', status: 'LATE', late_new_date: '2026-11-09' };

  const classListState = new Set<string>();
  const elementMap = new Map<string, any>();

  const createElement = (id: string) => ({
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    disabled: false,
    classList: {
      toggle(cls: string) {
        if (classListState.has(cls)) { classListState.delete(cls); return false; }
        classListState.add(cls); return true;
      },
      add(cls: string) { classListState.add(cls); },
      remove(cls: string) { classListState.delete(cls); },
      contains(cls: string) { return classListState.has(cls); }
    },
    setAttribute(attr: string, val: string) { (this as any)[attr] = val; },
    getAttribute(attr: string) { return (this as any)[attr]; },
    append() {},
    replaceChildren() {}
  });

  const document = {
    createElement(id: string) { return createElement(id); },
    querySelector(selector: string) {
      if (selector === '#app') return app;
      if (!elementMap.has(selector)) {
        elementMap.set(selector, createElement(selector.replace(/^[#.]/, '')));
      }
      return elementMap.get(selector);
    },
    querySelectorAll() { return []; }
  };

  const storage = new Map<string, string>();
  const localStorage = {
    getItem(k: string) { return storage.get(k) ?? null; },
    setItem(k: string, v: string) { storage.set(k, String(v)); }
  };

  const personalAccount = {
    id: 'p-loan-1',
    reference: 'LN-P01',
    type: 'SOLO_SELF_MANAGED',
    arrangement: 'NONE',
    funded_date: '2026-11-01',
    own_net: 90000000,      // ₹9L
    own_face: 100000000,    // ₹10L
    own_profit: 10000000    // ₹1L
  };

  const requests: string[] = [];
  const fetch = async (path: string) => {
    requests.push(path);
    let data: any;
    if (path === '/api/me') data = { username: 'test', ownerId: 'test-owner', csrf: 'test-csrf', role: 'OWNER' };
    else if (path === '/api/cash') data = { started: true, managed: 100000000, personal: 90000000, partnerHeld: 10000000, activity: [] };
    else if (path === '/api/dashboard/business') data = { today, yesterday: '2026-11-04', weekEnd: '2026-11-12', metrics };
    else if (path === '/api/dashboard/collections-forecast') data = { days: Array.from({ length: 10 }, (_, i) => ({ date: `2026-11-${String(10 + i).padStart(2, '0')}`, total: 0, pdf: 0 })), grandTotal: 0 }; // server always returns 10 days
    else if (path.startsWith('/api/dashboard/business/analytics?')) data = {
      period: { mode: 'current', start: '2026-11-01', end: '2026-11-30', chartStart: '2025-12-01', chartEnd: '2026-11-30', label: 'Current month' },
      totals: { count: 1, net: 90000000, profit: 10000000, face: 100000000 },
      monthly: [{ month: '2026-11', count: 1, net: 90000000, profit: 10000000 }],
      partners: [{ partyId: 'test-owner', name: 'Owner', loans: 1, net: 90000000, profit: 10000000, share: 100 }],
      forecast: [{ month: '2026-12', scheduled: 10000000, realized: 0, atRisk: 0, future: 10000000 }],
      forecastTotals: { realized: 0, atRisk: 0, future: 10000000 }
    };
    else if (path === '/api/dashboard/personal') data = {
      accounts: [personalAccount],
      breakdown: [],
      externalBreakdown: [],
      totals: {
        ownFace: 100000000,        // ₹10L
        ownNetExpected: 90000000,  // ₹9L
        ownNetFunded: 90000000,    // ₹9L
        ownProfitExpected: 10000000,// ₹1L
        ownCollectedRecorded: 0,
        managedCollected: 0
      }
    };
    else if (path.startsWith('/api/dashboard/personal/outstanding')) data = {
      count: 2, owed: 140000000, share: 150000000, received: 10000000, only: ['solo', 'joint', G, T], asked: [], range: null,
      sections: [
        { key: 'solo', label: 'Solo', count: 1, owed: 90000000, share: 100000000, received: 10000000, rows: [{ id: 'acc-s', reference: 'LNNOV2-1', type: 'SOLO_SELF_MANAGED', status: 'ACTIVE', agreement_date: '2026-11-02', borrower_name: 'Own Borrower', manager_name: null, loanDue: 100000000, loanOwed: 90000000, ownShare: 100000000, ownReceived: 10000000, ownOwed: 90000000, untracked: false }], parties: [{ key: 'b-own', name: 'Own Borrower', loans: 1, owed: 90000000, defaulted: false, untracked: false }] },
        { key: 'joint', label: 'Joint', count: 0, owed: 0, share: 0, received: 0, rows: [], parties: [] },
        { key: G, label: 'Through · Agent One', through: true, count: 1, owed: 50000000, share: 50000000, received: 0, rows: [{ id: 'acc-g', reference: 'LNNOV1-1', type: 'EXTERNAL', status: 'DEFAULTED', agreement_date: '2026-11-01', borrower_name: null, manager_name: 'Agent One', loanDue: 50000000, loanOwed: 50000000, ownShare: 50000000, ownReceived: 0, ownOwed: 50000000, untracked: true }], parties: [{ key: 'b-g', name: 'Agent One Borrower', loans: 2, owed: 50000000, defaulted: true, untracked: true }] },
        { key: T, label: 'Through · Agent Two', through: true, count: 0, owed: 0, share: 0, received: 0, rows: [], parties: [] },
      ],
    };
    else if (path.startsWith('/api/dashboard/personal/analytics?')) data = {
      period: { mode: 'current', start: '2026-11-01', end: '2026-11-30', chartStart: '2025-12-01', chartEnd: '2026-11-30', label: 'Current month' },
      monthly: [{ month: '2026-11', solo_net: 90000000, joint_net: 0, external_net: 0, solo_count: 1, joint_count: 0, external_count: 0 }],
      periodInvested: { solo: 90000000, joint: 0, external: 0, total: 90000000, soloCount: 1, jointCount: 0, externalCount: 0 },
      forecast: [{ month: '2026-12', scheduled: 10000000, confirmed: 0 }],
      externalUnscheduled: 0
    };
    else if (path.startsWith('/api/cheques/expected?')) {
      const params = new URL(path, 'http://localhost').searchParams;
      const through = { loan_id: 'acc-g', reference: 'LNNOV1-1', due_date: '2026-11-06', amount_paise: 5000000, sequence_no: 4, installment_count: 10, borrower_name: 'Agent One Borrower', borrower_phone: '' };
      const own = { loan_id: 'acc-s', reference: 'LNNOV2-1', due_date: '2026-11-06', amount_paise: 2000000, sequence_no: 3, installment_count: 5, borrower_name: 'Own Borrower', borrower_phone: '5555555555' };
      const pool = { loan_id: 'acc-t', reference: 'LNNOV3-1', due_date: '2026-11-07', amount_paise: 1000000, sequence_no: 1, installment_count: 8, borrower_name: 'Pool Borrower', borrower_phone: '' };
      data = { date: params.get('date'), endDate: params.get('to'), count: 3, amount: 8000000, sections: [
        { key: 'self', label: 'Solo / Joint', rows: [own], count: 1, amount: 2000000 },
        { key: G, label: 'Agent One', rows: [through], count: 1, amount: 5000000 },
        { key: T, label: 'Agent Two', rows: [pool], count: 1, amount: 1000000 }
      ], yetToCollect: { rows: [{ ...own, sequence_no: 2, due_date: '2026-10-06', amount_paise: 1200000, part_paid_paise: 800000, section: 'self' }], count: 1, amount: 1200000 } };
    }
    else if (path.startsWith('/api/cheques/pending-through')) {
      const partner = new URL(path, 'http://localhost').searchParams.get('partner') || G;
      const partners = [{ id: G, name: 'Agent One' }, { id: T, name: 'Agent Two' }];
      const row = (due_date: string, amount_paise: number, paid_paise = 0) => ({ loan_id: 'acc-t', reference: 'LNNOV3-1', due_date, amount_paise, paid_paise, sequence_no: 2, installment_count: 8 });
      data = partner === T
        ? { partnerId: T, partnerName: 'Agent Two', partners, asOf: '2026-11-05', parties: [], count: 0, amount: 0 }
        : { partnerId: G, partnerName: 'Agent One', partners, asOf: '2026-11-05', count: 3, amount: 9000000, parties: [
          { name: 'AB Traders', rows: [row('2026-10-01', 5000000), row('2026-10-15', 3000000, 2000000)], count: 2, amount: 8000000 },
          { name: 'Selvi', rows: [row('2026-11-02', 1000000)], count: 1, amount: 1000000 }
        ] };
    }
    else if (path.startsWith('/api/cheques?')) {
      const params = new URL(path, 'http://localhost').searchParams;
      const view = params.get('view');
      const rows = view === 'today' && params.get('to') ? [laterCheque, cheque] : view === 'yesterday' ? [cheque, passedCheque, lateCheque] : view === 'today' ? [cheque] : [];
      const date = params.get('date') || (view === 'yesterday' ? '2026-11-04' : today);
      data = { view, date, endDate: params.get('to') || date, today, yesterday: '2026-11-04', weekEnd: '2026-11-12', rows, count: rows.length, amount: rows.reduce((n, r) => n + r.amount_paise, 0) };
    } else if (path === '/api/accounts') data = [];
    else if (path === '/api/parties') data = [];
    else if (path === '/api/through-partners') data = [{ id: G, name: 'Agent One', active: true }, { id: T, name: 'Agent Two', active: true }];
    else throw Error('Unexpected request ' + path);
    return { ok: true, json: async () => data };
  };

  const context: any = {
    document,
    window: { addEventListener() {} },
    fetch,
    location: { hash: '#/business' },
    URLSearchParams,
    BigInt,
    Intl,
    localStorage,
    crypto: { randomUUID: () => 'test-key' },
    alert() {},
    confirm: () => true
  };

  const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  runInNewContext(source, context);
  await new Promise(resolve => setImmediate(resolve));

  // 1. Sidebar Structure
  assert.ok(app.innerHTML.includes('Dashboard'));
  const nav = app.innerHTML.match(/<nav class="nav"[^>]*>(.*?)<\/nav>/)?.[1] || '';
  assert.equal((nav.match(/<a /g) || []).length, 7); // five Main links, then Borrowers & Partners and Activity
  assert.ok(nav.includes('Activity'));
  assert.ok(nav.includes('Cheque Schedule'));
  assert.ok(nav.includes("Yesterday's Cheques"));
  assert.ok(nav.includes("All Loans"));
  assert.ok(nav.includes('Add Loan'));
  assert.ok(nav.includes('Borrowers & Partners'));
  assert.ok(!nav.includes('Cash Activity'), 'Cash Activity was removed');
  assert.ok(!nav.includes('Employees'), 'Employees moved into Settings');
  assert.ok(!nav.includes('Business settings'), 'so did Business settings');
  assert.ok(!nav.includes('nav-title'), 'the section headings gave way to a divider');
  assert.ok(app.innerHTML.includes('href="#/settings"'), 'Settings sits at the foot of the sidebar');

  // 2. SVG Icons
  assert.ok(nav.includes('<svg'));

  // 3. Desktop collapse and mobile menu controls
  assert.ok(app.innerHTML.includes('id="menuToggle"'));
  assert.ok(app.innerHTML.includes('id="collapseSidebar"'));
  assert.ok(app.innerHTML.includes('collapse-sidebar-btn'));
  assert.ok(app.innerHTML.includes('collapse-icon-wrap'));
  assert.ok(app.innerHTML.includes('collapse-kbd'));
  assert.ok(app.innerHTML.includes('aria-expanded='));
  assert.ok(app.innerHTML.includes('id="sidebarScrim"'));
  assert.ok(!app.innerHTML.includes('id="logout"'), 'Sign out is on the Settings page, not in the sidebar');

  // 4. Dashboard View Toggle
  assert.ok(app.innerHTML.includes('role="group" aria-label="Dashboard view"'));
  assert.ok(app.innerHTML.includes('href="#/personal"'));
  assert.ok(app.innerHTML.includes('href="#/business"'));

  // 5. Business portfolio and operational totals are rendered from separate live responses.
  assert.ok(app.innerHTML.includes('Loans Managed'));
  assert.ok(app.innerHTML.includes('Amount Invested'));
  assert.ok(app.innerHTML.includes('Expected Profit'));
  assert.ok(app.innerHTML.includes('₹9L'));
  assert.ok(app.innerHTML.includes('₹1L'));
  assert.ok(app.innerHTML.includes('role="group" aria-label="Loans by Month chart style"'));
  assert.ok(app.innerHTML.includes('role="group" aria-label="Profit Forecast chart style"'));
  assert.ok(app.innerHTML.includes('data-chart-view="bar"'));
  assert.ok(app.innerHTML.includes('data-chart-view="line"'));
  assert.ok(app.innerHTML.includes('Cheque Operations'));
  assert.ok(app.innerHTML.includes('₹1L'), 'Cheques today (₹1,00,000) displayed as ₹1L');
  assert.ok(app.innerHTML.includes('₹10L'), "Cheques yesterday (₹10,00,000) displayed as ₹10L");
  assert.ok(app.innerHTML.includes('₹1Cr'), 'Upcoming cheques (₹1,00,00,000) displayed as ₹1Cr');
  assert.ok(app.innerHTML.includes('2 older cheques still awaiting bank results'));

  // 6. Metric cards navigate to cheque views
  const cards = [
    ['#/cheques/today?date=', "Today's Cheques"],
    ['#/cheques/yesterday', "Yesterday's Cheques"],
    ['#/cheques/followup', 'Late / Unresolved Cheques'],
    ['#/cheques/upcoming', 'Upcoming Cheques']
  ];
  for (const [href, title] of cards) {
    assert.ok(app.innerHTML.includes('href="' + href), title + ' is reachable');
  }
  for (const [href, title] of cards) {
    context.location.hash = href.startsWith('#/cheques/today?') ? '#/cheques/today' : href;
    await runInNewContext('route()', context);
    assert.ok(app.innerHTML.includes(href.startsWith('#/cheques/today?') ? 'Cheque schedule' : title));
  }

  // 7. Today's cheques has no result action buttons
  context.location.hash = '#/cheques/today';
  await runInNewContext('route()', context);
  assert.ok(app.innerHTML.includes('Test Borrower'));
  assert.ok(!app.innerHTML.includes('class="button small cheque-result"'));
  assert.ok(app.innerHTML.includes('₹10.00L'), 'Cheque amount (₹10,00,000) displayed as ₹10.00L');
  assert.ok(app.innerHTML.includes('class="today-table"'));
  assert.ok(app.innerHTML.includes('Download PDF'));
  assert.ok(app.innerHTML.includes('Showing 1 cheque'));
  assert.ok(app.innerHTML.includes('<strong>Test Borrower</strong>'));
  assert.ok(!app.innerHTML.includes('9876543210') && !app.innerHTML.includes('Phone number'), 'no phone column');
  assert.ok(!app.innerHTML.includes('<th>Loan Ref</th>'));
  assert.ok(app.innerHTML.includes('Next 7 days'));
  assert.ok(app.innerHTML.includes('id="chequeRangeStart"'));
  context.location.hash = '#/cheques/today?date=2026-11-05&to=2026-11-11';
  await runInNewContext('route()', context);
  assert.ok(requests.some(path => path.includes('/api/cheques?view=today&date=2026-11-05&to=2026-11-11')));
  assert.ok(app.innerHTML.includes('href="/api/cheques/today.pdf?date=2026-11-05&to=2026-11-11"'), 'PDF lists every cheque by default');
  assert.ok(app.innerHTML.includes('Skip marked cheques'));
  assert.ok(app.innerHTML.indexOf('5 NOV 26</th>') < app.innerHTML.indexOf('Test Borrower</strong>'));
  assert.ok(app.innerHTML.indexOf('Test Borrower</strong>') < app.innerHTML.indexOf('7 NOV 26</th>'));
  assert.ok(app.innerHTML.indexOf('7 NOV 26</th>') < app.innerHTML.indexOf('Later Borrower</strong>'));

  // 7b. My collections tab: own cheques, then one section per Through partner, next 7 days by default
  assert.ok(app.innerHTML.includes('href="#/cheques/today?tab=collections"'));
  context.location.hash = '#/cheques/today?tab=collections';
  await runInNewContext('route()', context);
  const collectionsRequest = requests.filter(path => path.startsWith('/api/cheques/expected?')).at(-1)!;
  const collectionParams = new URL(collectionsRequest, 'http://localhost').searchParams;
  assert.equal(collectionParams.get('view'), null);
  assert.ok(collectionParams.get('date') && collectionParams.get('to'), 'defaults to a 7-day range');
  assert.ok(app.innerHTML.includes('<h1>My collections</h1>'));
  const page = app.innerHTML, at = (text: string) => { const i = page.indexOf(text); assert.ok(i >= 0, text); return i; };
  // date first, then Solo/Joint, Agent One, Agent Two, then the day's total
  assert.ok(at('<h2>6 NOV 26</h2>') < at('>Solo / Joint</th>'));
  assert.ok(at('>Solo / Joint</th>') < at('Own Borrower'));
  assert.ok(at('Own Borrower') < at('>Agent One</th>'));
  assert.ok(at('>Agent One</th>') < at('Agent One Borrower'));
  assert.ok(at('Agent One Borrower') < page.indexOf('>Total</th>', at('Agent One Borrower')));
  assert.ok(page.indexOf('₹70,000', at('Agent One Borrower')) > 0, 'day total for 6 Nov');
  assert.ok(at('<h2>7 NOV 26</h2>') < at('>Agent Two</th>'));
  assert.ok(at('>Agent Two</th>') < at('Pool Borrower'));
  assert.ok(page.includes('<span class="installment-no">3|5</span>'));
  assert.ok(page.includes('<span class="installment-no">4|10</span>'));
  assert.ok(!page.slice(at('<h1>My collections</h1>')).includes('Phone number'), 'no phone column');
  assert.ok(at('<h2>Overall</h2>') > at('Pool Borrower'));
  assert.ok(page.includes('Total · 3 payments'));
  assert.ok(at('<h2>Yet to collect</h2>') > at('Total · 3 payments'), 'yet to collect comes after the overall total');
  assert.ok(page.includes('Not included in the total'));
  assert.ok(page.slice(at('<h2>Yet to collect</h2>')).includes('₹12,000'));
  context.location.hash = '#/cheques/today?tab=collections&date=2026-11-05&to=2026-11-11';
  await runInNewContext('route()', context);
  assert.ok(requests.includes('/api/cheques/expected?date=2026-11-05&to=2026-11-11'));
  assert.ok(app.innerHTML.includes('/api/cheques/expected.pdf?date=2026-11-05&to=2026-11-11'));
  assert.ok(app.innerHTML.includes('&amp;tab=collections') || app.innerHTML.includes('&tab=collections'), 'range links stay on the tab');

  // 7b2. Pending tab: past-due unpaid Through installments, one table per party, the first partner by name by default
  assert.ok(app.innerHTML.includes('href="#/cheques/today?tab=pending"'), 'Pending tab next to My collections');
  context.location.hash = '#/cheques/today?tab=pending';
  await runInNewContext('route()', context);
  assert.equal(requests.at(-1), '/api/cheques/pending-through');
  {
    const page = app.innerHTML, at = (text: string) => { const i = page.indexOf(text); assert.ok(i >= 0, text); return i; };
    assert.ok(page.includes('<h1>Pending installments</h1>'));
    assert.ok(page.includes(`href="/api/cheques/pending-through.pdf?partner=${G}"`) && page.includes(`href="#/cheques/today?tab=pending&partner=${T}">Agent Two</a>`));
    assert.ok(page.includes('cheque-tab is-active" href="#/cheques/today?tab=pending"'));
    assert.ok(at('<h2>AB Traders</h2>') < at('<h2>Selvi</h2>'));
    assert.ok(at('<th class="pending-sno">S.No</th>') < at('<th>Due date</th>'));
    assert.ok(page.includes('01 OCT 26') && page.includes('Thursday'));
    assert.ok(page.includes('₹20,000 paid'), 'part-paid row shows what was paid');
    assert.ok(page.includes('Total · 2 pending') && page.includes('₹80,000'));
    assert.ok(page.includes('href="#/loans/acc-t"'));
  }
  context.location.hash = `#/cheques/today?tab=pending&partner=${T}`;
  await runInNewContext('route()', context);
  assert.equal(requests.at(-1), `/api/cheques/pending-through?partner=${T}`);
  assert.ok(app.innerHTML.includes('Nothing pending'));
  assert.ok(app.innerHTML.includes(`/api/cheques/pending-through.pdf?partner=${T}`));
  context.location.hash = '#/cheques/today?tab=collections&date=2026-11-05&to=2026-11-11';
  await runInNewContext('route()', context);

  // 7c. Filter: Solo / Joint plus each Through partner, all on by default; choosing some filters the page request and the PDF
  assert.ok(app.innerHTML.includes(`class="collection-filter-option is-active" data-section="${T}"`), 'all on by default');
  context.location.hash = `#/cheques/today?tab=collections&date=2026-11-05&to=2026-11-11&only=self,${G}`;
  await runInNewContext('route()', context);
  assert.ok(requests.includes(`/api/cheques/expected?date=2026-11-05&to=2026-11-11&only=self%2C${G}`));
  assert.ok(app.innerHTML.includes(`/api/cheques/expected.pdf?date=2026-11-05&amp;to=2026-11-11&amp;only=self%2C${G}`) || app.innerHTML.includes(`/api/cheques/expected.pdf?date=2026-11-05&to=2026-11-11&only=self%2C${G}`), 'PDF follows the filter');
  assert.ok(app.innerHTML.includes(`class="collection-filter-option" data-section="${T}"`), 'Agent Two off');
  assert.ok(app.innerHTML.includes(`only=self%2C${G}%2C${T}`) === false, 'turning Agent Two back on means all → no only param');
  context.location.hash = `#/cheques/today?tab=collections&date=2026-11-05&to=2026-11-11&only=${G}`;
  await runInNewContext('route()', context);
  assert.ok(app.innerHTML.includes(`data-section="${G}" aria-pressed="true" aria-disabled="true"`), 'last chosen type cannot be switched off');

  // 8. Yesterday's cheques has Passed and Late buttons
  context.location.hash = '#/cheques/yesterday';
  await runInNewContext('route()', context);
  assert.ok(app.innerHTML.includes('<h1>Yesterday\'s Cheques</h1>'));
  assert.ok(app.innerHTML.includes('4 NOV 26'));
  assert.ok(app.innerHTML.includes('Results confirmed'));
  assert.ok(app.innerHTML.includes('<strong>2</strong>'));
  assert.ok(app.innerHTML.includes('₹30.00L'));
  assert.ok(app.innerHTML.includes('Older pending'));
  assert.ok(app.innerHTML.includes('href="#/cheques/older"'));
  assert.ok(app.innerHTML.includes('class="yesterday-table"'));
  assert.ok(app.innerHTML.includes('href="#/loans/test-loan"'));
  assert.ok(app.innerHTML.includes('<strong>Test Borrower</strong>'));
  assert.ok(!app.innerHTML.includes('Loan reference'));
  assert.ok(!app.innerHTML.includes('LN-TEST'));
  assert.ok(app.innerHTML.includes('class="yesterday-status yesterday-status-passed"'));
  assert.ok(app.innerHTML.includes('class="yesterday-status yesterday-status-late">Late → 9 NOV<'));
  assert.ok(app.innerHTML.includes('Showing 3 cheques'));
  assert.ok(app.innerHTML.includes('data-status="PASSED"'));
  assert.ok(app.innerHTML.includes('data-status="LATE"') && app.innerHTML.includes('class="late-form hide" data-id="test-cheque"'));
  assert.ok(!app.innerHTML.includes('class="result-card'));

  // 9. Personal Finance Dashboard renders under same Dashboard navigation section with compact amounts
  context.location.hash = '#/personal';
  await runInNewContext('route()', context);
  assert.ok(app.innerHTML.includes('Personal finance'));
  assert.ok(app.innerHTML.includes('role="group" aria-label="Dashboard view"'));
  assert.ok(app.innerHTML.includes('href="#/business" title="Dashboard" class="active"'));
  assert.ok(app.innerHTML.includes('₹10L'), 'Personal face displayed as ₹10L');
  assert.ok(app.innerHTML.includes('₹9L'), 'Personal capital displayed as ₹9L');
  // Outstanding Amount replaces "Invested This Period": total on the card, details in the panel
  assert.ok(!app.innerHTML.includes('Invested This Period'));
  assert.ok(app.innerHTML.includes('id="outstandingCard"') && app.innerHTML.includes('Outstanding Amount') && app.innerHTML.includes('₹14L'), 'card shows the overall total');
  assert.ok(app.innerHTML.includes('class="personal-panel outstanding-panel hide" id="outstandingPanel"'), 'details stay closed until the card is clicked');
  for (const piece of ['data-section="solo"', `data-section="${G}"`, 'Party name', 'Own Borrower', 'Agent One Borrower', '2 loans', 'Solo total', 'Total outstanding', '₹14,00,000.00', 'Defaulted', 'No collections recorded', 'data-view="detailed" aria-pressed="true"', 'data-view="short"', 'href="/api/dashboard/personal/outstanding.pdf"', `data-key="${T}"`, 'Loans started in…'])
    assert.ok(app.innerHTML.includes(piece), piece);
  assert.equal(runInNewContext(`outstandingQuery({only:['solo','joint','${G}','${T}'],range:'all',from:'2026-01',to:'2026-03'})`, context), '', 'everything = no filter');
  assert.equal(runInNewContext(`outstandingQuery({only:['${G}'],range:'months',from:'2026-01',to:'2026-03'})`, context), `only=${G}&from=2026-01&to=2026-03`);
  // Short: totals per type only, no party lines
  const short = runInNewContext(`outstandingHtml({sections:[{key:'solo',label:'Solo',count:1,owed:100,parties:[{key:'x',name:'Hidden Party',loans:1,owed:100}]}],owed:100,count:1},'short')`, context);
  assert.ok(short.includes('Outstanding by type') && short.includes('Total outstanding') && !short.includes('Hidden Party'));
  // a Through pool with a partner's half: Total · Your share · Partners' share; other sections keep one column
  const tf = runInNewContext(`outstandingHtml({sections:[{key:'solo',label:'Solo',count:1,owed:100,loanOwed:100,parties:[{key:'s',name:'Solo Party',loans:1,owed:100,loanOwed:100}]},{key:'${T}',through:true,label:'Through · Agent Two',count:1,owed:25000000,loanOwed:50000000,parties:[{key:'t',name:'Pool Party',loans:1,owed:25000000,loanOwed:50000000}]}],owed:25000100,count:2})`, context);
  for (const piece of ['outstanding-split', '<span>Total</span><span>Your share</span><span>Partners&#39; share</span>', '₹5,00,000.00', '₹2,50,000.00', "Partners' share ₹2,50,000.00"])
    assert.ok(tf.includes(piece), piece);
  assert.equal(tf.split('outstanding-split"').length, 2, 'only the Through section is split');

  // 10. All Loans and Directory navigation
  context.location.hash = '#/loans';
  await runInNewContext('route()', context);
  assert.ok(app.innerHTML.includes('href="#/loans" title="All Loans" class="active"'));

  context.location.hash = '#/parties';
  await runInNewContext('route()', context);
  assert.ok(app.innerHTML.includes('href="#/parties" title="Borrowers & Partners" class="active"'));

  // 11. Test compact currency utility directly for various amounts
  const fmtCompact = runInNewContext('fmtCompact', context);
  assert.equal(fmtCompact(500000), '₹5,000', '₹5,000 stays in standard format');
  assert.equal(fmtCompact(1000000), '₹10,000', '₹10,000 stays in standard format');
  assert.equal(fmtCompact(5000000), '₹0.5L', '₹50,000 switches to ₹0.5L');
  assert.equal(fmtCompact(10000000), '₹1L', '₹1,00,000 switches to ₹1L');
  assert.equal(fmtCompact(100000000), '₹10L', '₹10,00,000 switches to ₹10L');
  assert.equal(fmtCompact(275000000), '₹27.5L', '₹27,50,000 switches to ₹27.5L');
  assert.equal(fmtCompact(1000000000), '₹1Cr', '₹1,00,00,000 switches to ₹1Cr');
  assert.equal(fmtCompact(1500000000), '₹1.5Cr', '₹1,50,00,000 switches to ₹1.5Cr');
});
