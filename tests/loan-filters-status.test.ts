import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('loan type multi-select categories and status filter with completed and defaulted options', async () => {
  const app = { innerHTML: '' };
  let loan3Contributions: any[] = [];
  const accounts = [
    {
      id: 'loan-1',
      reference: 'LN-SOLO',
      type: 'SOLO_SELF_MANAGED',
      arrangement: 'NONE',
      borrower_name: 'Solo Borrower',
      face_paise: 100000000,
      collected_paise: 20000000,
      status: 'ACTIVE',
      next_due_date: '2026-12-01',
      installments_left: 3,
      missed_count: 0,
      agreement_date: '2026-11-01'
    },
    {
      id: 'loan-2',
      reference: 'LN-JOINT',
      type: 'JOINT_SELF_MANAGED',
      arrangement: 'NONE',
      borrower_name: 'Joint Borrower',
      face_paise: 200000000,
      collected_paise: 200000000,
      status: 'COMPLETED',
      next_due_date: null,
      installments_left: 0,
      missed_count: 0,
      agreement_date: '2026-11-02'
    },
    {
      id: 'loan-3',
      reference: 'LN-EXTERNAL',
      type: 'EXTERNAL',
      arrangement: 'MANAGED_POOL',
      through_partner_id: 'true-finance-id',
      manager_name: 'Agent Two',
      receipt_count: 0,
      face_paise: 300000000,
      collected_paise: 10000000,
      status: 'DEFAULTED',
      next_due_date: '2026-10-20',
      installments_left: 4,
      missed_count: 1,
      agreement_date: '2026-11-03'
    }
  ];

  const classListState = new Set<string>();
  const elementMap = new Map<string, any>();

  const createElement = (id: string) => ({
    id,
    value: '',
    checked: false,
    textContent: '',
    innerHTML: '',
    disabled: false,
    classList: {
      toggle(cls: string, force?: boolean) {
        if (force !== undefined) {
          if (force) classListState.add(cls); else classListState.delete(cls);
          return force;
        }
        if (classListState.has(cls)) { classListState.delete(cls); return false; }
        classListState.add(cls); return true;
      },
      add(cls: string) { classListState.add(cls); },
      remove(cls: string) { classListState.delete(cls); },
      contains(cls: string) { return classListState.has(cls); }
    },
    setAttribute(attr: string, val: string) { (this as any)[attr] = val; },
    getAttribute(attr: string) { return (this as any)[attr]; },
    closest(sel: string) { return this; },
    querySelector(sel: string) { const key=id+' '+sel; if(!elementMap.has(key))elementMap.set(key,createElement(key)); return elementMap.get(key); },
    querySelectorAll(sel: string) { return []; },
    focus() {},
    append(...children: any[]) { (this as any).children=((this as any).children||[]).concat(children); },
    replaceChildren() {}
  });

  const statusChoice = { ...createElement('status-active'), dataset: { value: 'ACTIVE' }, textContent: 'Active' };
  const sortChoice = { ...createElement('sort-old'), dataset: { value: 'old' }, textContent: 'Oldest first' };

  const document = {
    createElement(id: string) { return createElement(id); },
    querySelector(selector: string) {
      if (selector === '#app') return app;
      if (!elementMap.has(selector)) {
        elementMap.set(selector, createElement(selector.replace(/^[#.]/, '')));
      }
      return elementMap.get(selector);
    },
    querySelectorAll(selector: string) {
      if (selector === '.loan-type-cb:checked') {
        return (context.__checkedTypeCbs || []).filter((cb: any) => cb.checked);
      }
      if (selector === '.loan-type-cb') {
        return context.__checkedTypeCbs || [];
      }
      if (selector === '#loanStatusOptions .loan-select-option') return [statusChoice];
      if (selector === '#loanSortOptions .loan-select-option') return [sortChoice];
      return [];
    }
  };

  const storage = new Map<string, string>();
  const localStorage = {
    getItem(k: string) { return storage.get(k) ?? null; },
    setItem(k: string, v: string) { storage.set(k, String(v)); }
  };

  const fetch = async (path: string) => {
    let data: any;
    if (path === '/api/me') data = { username: 'test', ownerId: 'test-owner', ownerPartyId: 'owner', csrf: 'test-csrf' };
    else if (path === '/api/accounts') data = accounts;
    else if (path === '/api/through-partners') data = [{ id: 'true-finance-id', name: 'Agent Two', active: true }];
    else if (path === '/api/parties') data = [{ id: 'agent-one-id', name: 'Agent One', roles: 'INVESTOR,MANAGER', active: true }];
    else if (path === '/api/accounts/loan-1') data = {
      account: accounts[0],
      installments: [],
      contributions: [],
      receipts: [],
      distributions: [],
      collected_paise: accounts[0].collected_paise
    };
    else if (path === '/api/accounts/loan-3') data = {
      account: accounts[2],
      installments: [],
      contributions: loan3Contributions,
      receipts: [],
      distributions: [],
      collected_paise: accounts[2].collected_paise
    };
    else if (/^\/api\/accounts\/[\w-]+\/documents$/.test(path)) data = [];
    else throw Error('Unexpected request ' + path);
    return { ok: true, json: async () => data };
  };

  const cbSolo = { ...createElement('cb-solo'), value: 'SOLO_SELF_MANAGED', checked: false };
  const cbJoint = { ...createElement('cb-joint'), value: 'JOINT_SELF_MANAGED', checked: false };
  const cbExt = { ...createElement('cb-ext'), value: 'EXTERNAL', checked: false };

  const context: any = {
    document,
    window: { addEventListener() {} },
    fetch,
    location: { hash: '#/loans' },
    URLSearchParams,
    BigInt,
    Intl,
    localStorage,
    crypto: { randomUUID: () => 'test-key' },
    alert() {},
    confirm: () => true,
    __checkedTypeCbs: [cbSolo, cbJoint, cbExt]
  };

  const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  runInNewContext(source, context);
  await new Promise(resolve => setImmediate(resolve));

  // 1. Verify All Loans markup contains the loan types by their plain names
  assert.ok(document.querySelector('.loan-type-cb[value="SOLO_SELF_MANAGED"]').closest('label').querySelector('span').textContent==='Solo', 'Contains Solo');
  assert.ok(!app.innerHTML.includes('Ayyappan'), 'no owner name on All Loans');
  assert.ok(document.querySelector('.loan-type-cb[value="JOINT_SELF_MANAGED"]').closest('label').querySelector('span').textContent==='Joint', 'Contains Joint');
  assert.ok(document.querySelector('.loan-type-cb[value="EXTERNAL"]').closest('label').querySelector('span').textContent==='Through', 'Contains Through');
  assert.ok(document.querySelector('.list-controls').children[0].innerHTML.includes('id="loanThrough"'), 'Contains Through filter');

  // 2. Verify loan type dropdown supports multi-select checkboxes
  assert.ok(app.innerHTML.includes('id="loanTypeDropdown"'), 'Contains loan type dropdown');
  assert.ok(app.innerHTML.includes('id="loanTypeBtn"'), 'Contains loan type dropdown toggle button');
  assert.ok(app.innerHTML.includes('id="loanTypeMenu"'), 'Contains loan type dropdown menu');
  assert.ok(app.innerHTML.includes('class="loan-type-cb" value="SOLO_SELF_MANAGED"'));
  assert.ok(app.innerHTML.includes('class="loan-type-cb" value="JOINT_SELF_MANAGED"'));
  assert.ok(app.innerHTML.includes('class="loan-type-cb" value="EXTERNAL"'));
  assert.ok(app.innerHTML.includes('id="loanStatusTrigger"'));
  assert.ok(app.innerHTML.includes('id="loanSortTrigger"'));
  statusChoice.onclick();
  assert.equal(document.querySelector('#loanStatus').value, 'ACTIVE');
  sortChoice.onclick();
  assert.equal(document.querySelector('#loanSort').value, 'old');
  document.querySelector('#loanStatus').value = '';
  document.querySelector('#loanSort').value = 'new';
  runInNewContext('state.loanFilters=null', context); // filters now persist across visits; start fresh
  await runInNewContext('route()', context);

  // 3. Verify Status filter has Active, Completed, and Defaulted (Stopped paying)
  assert.ok(app.innerHTML.includes('<option value="ACTIVE">Active</option>'));
  assert.ok(app.innerHTML.includes('<option value="COMPLETED">Completed</option>'));
  assert.ok(app.innerHTML.includes('<option value="DEFAULTED">Defaulted (Stopped paying)</option>'));

  // 4. Verify table rows display the updated loan type labels and status badges
  const loanRows = document.querySelector('#loanRows').innerHTML;
  assert.ok(loanRows.includes('LN-SOLO'));
  assert.ok(loanRows.includes('LN-JOINT'));
  assert.ok(loanRows.includes('LN-EXTERNAL'));
  assert.ok(loanRows.includes('Not tracked'));
  assert.ok(!loanRows.includes('loan-owners'), 'a Through loan with only my money gets no owners tag');
  assert.ok(runInNewContext(`poolOwnersTag({arrangement:'MANAGED_POOL',partner_ids:'owner,agent-one-id'})`, context).includes('You + 1 partner'));
  assert.ok(runInNewContext(`poolOwnersTag({arrangement:'MANAGED_POOL',partner_ids:'owner,a,b'})`, context).includes('You + 2 partners'));
  assert.ok(loanRows.includes('Completed</span>'));
  assert.ok(loanRows.includes('Defaulted (Stopped paying)</span>'));
  assert.ok(loanRows.includes('class="loan-closed"'));
  assert.ok(loanRows.includes('class="loan-missed"'));
  assert.ok(!loanRows.includes('1 DEC 26'));
  assert.ok(!loanRows.includes('Installments left'));

  // 5. Test loan detail page for Defaulted loan (loan-3)
  context.location.hash = '#/loans/loan-3';
  await runInNewContext('route()', context);
  assert.ok(app.innerHTML.includes('Defaulted (Stopped paying)'));
  assert.ok(app.innerHTML.includes('id="accountStatusSelect"'));
  assert.ok(app.innerHTML.includes('Borrower has completely stopped paying the debt back'));
  assert.ok(app.innerHTML.includes('id="editManagerId"'));
  assert.ok(app.innerHTML.includes('id="editPartnerRows"'), 'Through loans can take partners who put money in');
  assert.ok(app.innerHTML.includes('Partners who put money in with you (optional)'));
  assert.ok(app.innerHTML.includes('Through</td><td>Agent Two'));
  assert.ok(app.innerHTML.includes('Not tracked'));
  assert.ok(!app.innerHTML.includes('cheque-result-detail passed'));
  // only my money: no owners tag, no "whose money" choice; with a money partner: "You + 1 partner"
  assert.ok(!app.innerHTML.includes('class="loan-detail-owners"'));
  assert.ok(!app.innerHTML.includes('editPoolOwners'));
  assert.ok(!app.innerHTML.includes('share-switch'), 'only my money: one view, no switch');
  loan3Contributions = [
    { id: 'c-o', party_id: 'owner', face_paise: 250000000, net_paise: 225000000, profit_paise: 25000000, entered_paise: 250000000, input_basis: 'FACE_SHARE', collected_paise: 8333333 },
    { id: 'c-g', party_id: 'agent-one-id', face_paise: 50000000, net_paise: 45000000, profit_paise: 5000000, entered_paise: 50000000, input_basis: 'FACE_SHARE', collected_paise: 1666667 }
  ];
  await runInNewContext('apiCache.clear(); route()', context);
  assert.ok(app.innerHTML.includes('<div class="loan-detail-owners">You + 1 partner</div>'));
  // My share / Whole loan: My share shows first; each figure carries both values
  assert.ok(app.innerHTML.includes('data-share="mine" aria-pressed="true">My share</button>') && app.innerHTML.includes('>Whole loan</button>'));
  assert.ok(app.innerHTML.includes('<strong class="loan-detail-face" data-whole="₹30,00,000.00" data-mine="₹25,00,000.00">₹25,00,000.00</strong>'), 'loan amount: my share first');
});
