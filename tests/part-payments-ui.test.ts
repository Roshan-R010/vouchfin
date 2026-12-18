import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';

const appCode = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('loan page: part-paid installment shows a bar, one icon at most, panel helpers', async () => {
  const account = { id: 'loan-1', reference: 'LNNOV1-1', type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', face_paise: 6000000, net_paise: 5400000, interest_paise: 600000, collected_paise: 0, status: 'ACTIVE', agreement_date: '2026-11-01', rate_text: '10', notes: '', borrower_id: 'bor-1', borrower_name: 'AB Traders' };
  const installments: any[] = [
    { id: 'inst-1', cheque_id: 'cheque-1', sequence_no: 1, due_date: '2026-10-05', amount_paise: 2000000, paid_paise: 2000000, cheque_status: 'PASSED', received_on: '2026-10-06', part_payments: [] },
    { id: 'inst-2', cheque_id: 'cheque-2', sequence_no: 2, due_date: '2026-11-05', amount_paise: 2000000, paid_paise: 1000000, cheque_status: 'SET_ASIDE', part_payments: [{ id: 'r1', received_date: '2026-11-20', amount_paise: 1000000 }] },
    { id: 'inst-3', cheque_id: 'cheque-3', sequence_no: 3, due_date: '2099-01-05', amount_paise: 2000000, paid_paise: 0, cheque_status: 'PENDING', part_payments: [] }
  ];
  const parties = [{ id: 'bor-1', name: 'AB Traders', kind: 'ORGANIZATION', roles: 'BORROWER', active: true }];
  const app = { innerHTML: '' };
  const elementMap = new Map();
  const savedPreferences = new Map<string,string>();
  let submittedAccount: any;

  const makeElement = (tag: string, id: string = '') => {
    const el: any = {
      tagName: tag.toUpperCase(),
      id,
      name: id,
      className: '',
      value: '',
      innerHTML: '',
      textContent: '',
      children: [],
      classList: {
        toggle(cls: string, force?: boolean) { return false; },
        contains(cls: string) { return false; },
        add() {},
        remove() {}
      },
      setAttribute() {},
      getAttribute() { return null; },
      scrollIntoView() {},
      addEventListener() {},
      querySelector(selector: string) {
        if (!elementMap.has(selector)) {
          elementMap.set(selector, makeElement('div', selector.replace('#', '')));
        }
        return elementMap.get(selector);
      },
      querySelectorAll() { return []; },
      append() {},
      replaceChildren() {},
      accountType: { value: 'solo', onchange: null },
      basis: { value: 'FACE_SHARE', onchange: null },
      face: { value: '1000000', oninput: null },
      rate: { value: '10', oninput: null },
      commissionPercent: { value: '', oninput: null }
    };
    return el;
  };

  const document = {
    createElement(tag: string) {
      return makeElement(tag);
    },
    querySelector(selector: string) {
      if (selector === '#app') return app;
      if (!elementMap.has(selector)) {
        elementMap.set(selector, makeElement('div', selector.replace('#', '')));
      }
      return elementMap.get(selector);
    },
    querySelectorAll(selector: string) {
      return [];
    }
  };

  const context: any = {
    document,
    app,
    URLSearchParams,
    URL,
    crypto,
    setTimeout,
    clearTimeout,
    localStorage: { getItem: (key:string) => savedPreferences.get(key)||null, setItem: (key:string,value:string) => {savedPreferences.set(key,value);} },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    location: { hash: '#/loans' },
    window: { addEventListener: () => {} },
    fetch: async (path: string, opts: any = {}) => {
      let data: any;
      if (path === '/api/me') data = { username: 'owner', role: 'OWNER', ownerPartyId: 'owner-id', csrf: 'csrf-123' };
      else if (path === '/api/accounts') data = [account];
      else if (path === '/api/parties') data = parties;
      else if (path === '/api/through-partners') data = [];
      else if (path === '/api/accounts/loan-1') data = { account, installments, contributions: [], receipts: [], distributions: [], collected_paise: 0 };
      else if (/^\/api\/accounts\/[\w-]+\/documents$/.test(path)) data = [];
      else if (/^\/api\/dashboard\//.test(path)) data = {};
      else throw new Error('Unhandled fetch: ' + path);
      return { ok: true, json: async () => data };
    },
    console
  };

  runInNewContext(appCode, context);
  await runInNewContext('init()', context);
  context.location.hash = '#/loans/loan-1';
  await runInNewContext('route()', context);

  const rowOf = (html: string, n: number) => html.split('<tr').find(r => r.includes(`Installment ${n} due date`) || r.includes(`data-seq="${n}"`)) || '';
  let html = app.innerHTML;
  const row2 = rowOf(html, 2);
  assert.ok(row2.includes('part-bar part-bar--overdue'), 'past due and short → red bar');
  assert.ok(row2.includes('width:50%'));
  assert.ok(row2.includes('₹10,000 / ₹20,000'));
  assert.ok(!row2.includes('cheque-result-detail'), 'buttons replaced by the bar');
  assert.equal((html.match(/class="part-pay-icon"/g) || []).length, 0, 'earliest open installment is in part mode → no icon anywhere');
  assert.ok(html.includes('id="partPaymentMenuBtn"'), '⋯ menu offers Part payment…');
  assert.ok(html.includes('id="partPaymentPanel"'));

  // ⋯ Select installments: only pending, unpaid cheques get a checkbox — future ones too
  assert.ok(html.includes('id="selectInstallmentsBtn"'), '⋯ menu offers Select installments…');
  assert.ok(html.includes('id="bulkResultBar"'));
  assert.ok(rowOf(html, 3).includes('class="bulk-pick" data-id="cheque-3"'), 'future pending cheque can be selected');
  assert.ok(!rowOf(html, 1).includes('bulk-pick'), 'passed cheque cannot be selected');
  assert.ok(!row2.includes('bulk-pick'), 'part-paid installment cannot be selected');
  // Solo: a Passed cheque shows its received date, which can be changed; the bulk bar asks for the date too
  assert.ok(rowOf(html, 1).includes('class="received-on received-edit" data-id="inst-1"') && rowOf(html, 1).includes('data-current="2026-10-06"'));
  assert.ok(html.includes('id="bulkReceivedDate"') && html.includes('min="2026-11-01"'), 'bulk Passed takes a received date');
  assert.ok(html.includes('id="bulkLateBtn"') && html.includes('id="bulkLateDate"') && !html.includes('bulkBouncedBtn'), 'bulk Late with one optional new date');
  // ⋯ Close loan: everything still open (₹10,000 left on #2 + ₹20,000 on #3)
  assert.ok(html.includes('id="closeLoanBtn"'), '⋯ menu offers Close loan');
  assert.ok(html.includes('Close loan · ₹30,000'));

  // a due, pending cheque: ✓ Paid comes with an inline Received on form posting to the cheque
  installments.push({ id: 'inst-4', cheque_id: 'cheque-4', sequence_no: 4, due_date: '2026-11-25', amount_paise: 2000000, paid_paise: 0, cheque_status: 'PENDING', part_payments: [] });
  await runInNewContext('route()', context);
  const due = rowOf(app.innerHTML, 4);
  assert.ok(due.includes('data-status="PASSED"') && due.includes('class="passed-form hide" data-id="inst-4" data-cheque="cheque-4"'), 'cheque Passed asks for the date');
  // Late sits beside Passed and asks for an optional new date after the cheque date
  assert.ok(due.includes('class="cheque-result-detail late" data-id="cheque-4" data-status="LATE"'), 'Late button');
  assert.ok(due.includes('class="late-form hide" data-id="cheque-4"') && due.includes('min="2026-11-26"') && !due.includes('late-date" name="newDate" required'), 'optional new date, after the cheque date');
  assert.ok(!due.includes('BOUNCED') && !due.includes('Bounce'));
  installments.pop();
  // a cheque not due yet can be marked Late (no Passed yet)
  const future = rowOf(html, 3);
  assert.ok(future.includes('data-id="cheque-3" data-status="LATE"') && !future.includes('data-id="cheque-3" data-status="PASSED"'), 'future cheque: Late only');

  // #2 complete → green bar, icon moves to #3
  installments[1].paid_paise = 2000000;
  installments[1].part_payments.push({ id: 'r2', received_date: '2026-11-25', amount_paise: 1000000 });
  await runInNewContext('route()', context);
  html = app.innerHTML;
  assert.ok(rowOf(html, 2).includes('part-bar part-bar--complete'));
  assert.ok(rowOf(html, 2).includes('Paid in parts'));
  assert.equal((html.match(/class="part-pay-icon"/g) || []).length, 1);
  assert.ok(rowOf(html, 3).includes('class="part-pay-icon"'), 'icon on #3');

  // #3 late with no date yet → locked: only "＋ New date" (no Passed, no part payments, no date edit, not selectable)
  Object.assign(installments[2], { cheque_status: 'LATE', cheque_date: '2099-01-05', late_on: '2026-12-01' });
  await runInNewContext('route()', context);
  html = app.innerHTML;
  let row3 = rowOf(html, 3);
  assert.ok(row3.includes('Late · no date yet') && row3.includes('marked 1 DEC 26'), 'late row says so and when it was marked');
  assert.ok(row3.includes('redeposit-open') && row3.includes('＋ New date') && row3.includes('min="2099-01-06"'), 'late row offers a new date after its own');
  assert.ok(!row3.includes('data-status="PASSED"') && !row3.includes('data-status="LATE"'), 'no Passed / Late on a late row');
  assert.ok(!row3.includes('part-pay-icon') && !row3.includes('bulk-pick') && !row3.includes('installment-date'), 'locked');

  // #3 given a new date → the late cheque becomes a reference row above, the new one (↳) acts as a normal installment
  Object.assign(installments[2], { cheque_id: 'cheque-3b', cheque_status: 'PENDING', cheque_date: '2099-02-01', replaces_cheque_id: 'cheque-3', late_on: null,
    earlier_cheques: [{ id: 'cheque-3', scheduled_date: '2099-01-05', amount_paise: 2000000, status: 'LATE', late_marked_on: '2026-12-01' }] });
  await runInNewContext('route()', context);
  html = app.innerHTML;
  const ref = html.split('<tr').find(r => r.includes('data-ref-seq="3"')) || '';
  assert.ok(ref.includes('Late · marked 1 DEC') && ref.includes('Reference'), 'late cheque kept as a reference row');
  assert.ok(!ref.includes('<button') && !ref.includes('<input'), 'reference row cannot be edited');
  assert.ok(html.indexOf('data-ref-seq="3"') < html.indexOf('data-seq="3"'), 'reference row sits above the new one');
  row3 = rowOf(html, 3);
  assert.ok(row3.includes('redeposit-mark') && row3.includes('value="2099-02-01"'), 'new row shows ↳ and its own date');
  assert.ok(row3.includes('class="bulk-pick" data-id="cheque-3b"') && row3.includes('part-pay-icon'), 'new row works like any installment');
  assert.ok(row3.includes('redeposit-remove'), 'a new date with nothing recorded can be removed');
  assert.ok(html.includes('data-id="cheque-3" data-status="LATE" data-late="" data-new-date="1"'), 'Undo Late is offered for the cheque behind the new date');
  assert.ok(html.includes('Undo Passed / Late') && row3.includes('data-id="cheque-3b" data-status="LATE"'), 'the new date can be late again');
  Object.assign(installments[2], { cheque_id: 'cheque-3', cheque_status: 'PENDING', cheque_date: null, replaces_cheque_id: null, earlier_cheques: [] });

  // Pure helpers used by the panel
  assert.equal(runInNewContext(`JSON.stringify(partPaymentPayload([{id:'r1',receivedDate:'2026-11-20',amount:'10000'},{receivedDate:'2026-12-01',amount:' 5,000 '},{receivedDate:'2026-12-01',amount:''}]))`, context),
    '[{"id":"r1","receivedDate":"2026-11-20","amount":"10000"},{"receivedDate":"2026-12-01","amount":"5000"}]');
  const partial = JSON.parse(runInNewContext(`JSON.stringify(partPaymentState({amount_paise:2000000,due_date:'2099-01-01',part_payments:[{amount_paise:500000}]},'2026-12-01'))`, context));
  assert.deepEqual(partial, { paid: 500000, pct: 25, tone: 'partial', complete: false });
  const panel = runInNewContext(`partPanelHtml({sequence_no:2,amount_paise:2000000},[{id:'r1',receivedDate:'2026-11-20',amount:'10000'}],true)`, context);
  assert.ok(panel.includes('value="10000"'));
  assert.ok(panel.includes('id="partPanelConfirm"'));
  assert.ok(!runInNewContext(`partPanelHtml({sequence_no:2,amount_paise:2000000},[],false)`, context).includes('partPanelConfirm'), 'read-only when loan not active');

  // loan-page buttons follow the same page + action rule as the server routes
  const can = (me: string, page: string, action?: string) => runInNewContext(`(()=>{const keep=state.me;state.me=${me};try{return canDo(${JSON.stringify(page)}${action ? ',' + JSON.stringify(action) : ''});}finally{state.me=keep;}})()`, context);
  const clerk = `{role:'EMPLOYEE',allowedPages:['loans','receipts'],allowedActions:['confirm_cheque_result']}`;
  assert.equal(can(clerk, 'receipts', 'confirm_cheque_result'), true, 'close loan allowed');
  assert.equal(can(clerk, 'cheques', 'confirm_cheque_result'), false, 'no Cheques page → no bulk Passed / Late');
  assert.equal(can(clerk, 'cheques', 'edit_finalized_records'), false);
  assert.equal(can(`{role:'ADMIN'}`, 'cheques', 'edit_finalized_records'), true);

  // Through loan: an installment marked Passed can be undone from ⋯ (no cheques involved)
  Object.assign(account, { type: 'EXTERNAL', arrangement: 'OWN_STAKE_EXTERNALLY_MANAGED', through_partner_id: 'agent-one-id', manager_name: 'Agent One', status: 'COMPLETED' });
  installments.splice(0, installments.length,
    { id: 'tinst-1', sequence_no: 1, due_date: '2026-10-05', amount_paise: 3000000, paid_paise: 3000000, passed_receipts: 1, received_on: '2026-10-07', part_payments: [] },
    { id: 'tinst-2', sequence_no: 2, due_date: '2026-11-05', amount_paise: 3000000, paid_paise: 0, passed_receipts: 0, part_payments: [] });
  await runInNewContext('route()', context);
  const through = app.innerHTML;
  assert.ok(through.includes('>Undo Passed</button>'), 'Through loans offer Undo Passed (no Late)');
  assert.ok(through.includes('data-id="tinst-1" data-status="PASSED" data-late="" data-new-date="" data-through="1"'), 'the passed installment is listed, even on a completed loan');
  assert.ok(!through.includes('data-id="tinst-2" data-status="PASSED"'), 'an unpaid one has nothing to undo');
  // the received date sits next to Paid and can be changed on a Passed installment
  assert.ok(rowOf(through, 1).includes('class="received-on received-edit" data-id="tinst-1"'), 'received date is editable');
  assert.ok(rowOf(through, 1).includes('class="passed-form received-form hide" data-id="tinst-1" data-current="2026-10-07"'));
  installments[0].passed_receipts = 0;
  await runInNewContext('route()', context);
  assert.ok(!app.innerHTML.includes('data-through="1"'), 'paid only in parts: nothing to undo here');
  assert.ok(rowOf(app.innerHTML, 1).includes('<span class="received-on"') && !rowOf(app.innerHTML, 1).includes('received-edit'), 'paid in parts: date shown, edited in the part panel instead');

  // an open Through installment: ✓ Paid opens an inline "Received on" form (hidden until clicked), defaulting to today
  Object.assign(account, { status: 'ACTIVE' });
  await runInNewContext('route()', context);
  const open = rowOf(app.innerHTML, 2);
  assert.ok(open.includes('class="cheque-result-detail passed installment-paid" data-id="tinst-2">✓ Paid</button>'), 'one button, and it says Paid');
  assert.ok(open.includes('class="passed-form hide" data-id="tinst-2"'), 'Paid comes with a date form');
  // Cancel is gone: no Cancel button, no decision vocabulary. (The form's ✕ still has
  // aria-label="Cancel" — that cancels the form, not the installment.)
  assert.ok(!open.includes('>Cancel</button>') && !open.includes('data-decision') && !open.includes('installment-decision'), 'Cancel is gone');
  assert.ok(open.includes('name="receivedDate"') && open.includes('min="2026-11-01"'), 'date can not go before the loan date');
  // Save comes before the date in the markup: it opens under the cursor, and the date is
  // there for the times it needs changing. No label and no amount ride along.
  assert.ok(open.indexOf('✓ Save') < open.indexOf('name="receivedDate"'), 'save first, date to its right');
  assert.ok(!open.includes('Received on') && !open.includes('passed-form-amount'), 'no label, no amount in the form');

});
