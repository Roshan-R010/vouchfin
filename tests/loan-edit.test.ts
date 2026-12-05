import test from 'node:test';
import assert from 'node:assert/strict';
import { loanTermChanges, hasActivePayments, samePercent } from '../src/domain/loan-edit.ts';

const parse = (v: unknown) => { const s = String(v ?? '').replace(/,/g, '').trim(); if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new Error('bad'); const [w, f = ''] = s.split('.'); return BigInt(w) * 100n + BigInt(f.padEnd(2, '0')); };
const loan = { face_paise: 2500000, rate_text: '17', commission_percent: null, agreement_date: '2026-11-09' };
const contribs = [
  { party_id: 'owner', input_basis: 'FACE_SHARE', entered_paise: 2000000 },
  { party_id: 'p1', input_basis: 'FACE_SHARE', entered_paise: 500000 },
];
const cash = { ownerCashSource: 'MANAGED', partnerCustody: [{ partyId: 'p1', custody: 'ALREADY_HELD' }] };
const none = { face: false, rate: false, commission: false, contributors: false, cash: false, date: false };

test('Edit Loan sending every field back unchanged is not a change', () => {
  const form = { face: '25,000', rate: '17.0', commissionPercent: '', agreementDate: '2026-11-09', ownerCashSource: 'MANAGED', basis: 'FACE_SHARE',
    partners: [{ partyId: 'p1', amount: '5000.00' }], partnerCustody: [{ partyId: 'p1', custody: 'ALREADY_HELD' }], status: 'ACTIVE', notes: 'x' };
  assert.deepEqual(loanTermChanges(form, loan, contribs, 'owner', cash, parse), none);
  assert.deepEqual(loanTermChanges({ status: 'ACTIVE' }, loan, contribs, 'owner', cash, parse), none, 'status only');
});

test('real changes are still caught', () => {
  const c = (data: any) => loanTermChanges(data, loan, contribs, 'owner', cash, parse);
  assert.equal(c({ face: '26000' }).face, true);
  assert.equal(c({ rate: '18' }).rate, true);
  assert.equal(c({ commissionPercent: '1' }).commission, true);
  assert.equal(c({ agreementDate: '2026-11-10' }).date, true);
  assert.equal(c({ partners: [{ partyId: 'p1', amount: '6000' }] }).contributors, true, 'amount');
  assert.equal(c({ partners: [{ partyId: 'p2', amount: '5000' }] }).contributors, true, 'person');
  assert.equal(c({ partners: [] }).contributors, true, 'removed');
  assert.equal(c({ partners: [{ partyId: 'p1', amount: '5000' }], basis: 'NET_CASH' }).contributors, true, 'basis flipped');
  assert.equal(c({ partners: [{ partyId: 'p1', amount: 'abc' }] }).contributors, true, 'bad amount goes on to validation');
  assert.equal(c({ ownerCashSource: 'OUTSIDE' }).cash, true);
  assert.equal(c({ partnerCustody: [{ partyId: 'p1', custody: 'DIRECT' }] }).cash, true);
});

test('loan with no stored cash movement: form defaults are not a change', () => {
  const empty = { ownerCashSource: 'MANAGED', partnerCustody: [] };
  assert.equal(loanTermChanges({ ownerCashSource: 'MANAGED', partnerCustody: [{ partyId: 'p1', custody: 'NEW_HELD' }] }, loan, contribs, 'owner', empty, parse).cash, false);
});

test('reversed payments do not count as paid', () => {
  assert.equal(hasActivePayments([]), false);
  assert.equal(hasActivePayments([{ id: 'r1', reversal_of: null }]), true);
  assert.equal(hasActivePayments([{ id: 'r1', reversal_of: null }, { id: 'r2', reversal_of: 'r1' }]), false);
  assert.equal(hasActivePayments([{ id: 'r1', reversal_of: null }, { id: 'r2', reversal_of: 'r1' }, { id: 'r3', reversal_of: null }]), true);
});

test('samePercent', () => {
  assert.ok(samePercent('17', '17.0') && samePercent('', null) && samePercent(' 2.5 ', '2.50'));
  assert.ok(!samePercent('17', '17.5') && !samePercent('', '1'));
});
