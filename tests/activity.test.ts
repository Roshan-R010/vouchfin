import test from 'node:test';
import assert from 'node:assert/strict';
import { activityEvents, monthBounds } from '../src/domain/activity.ts';

const row = (extra: Record<string, unknown>) => ({
  id: 'e1', entity: 'account', entity_id: 'x', action: 'created', detail: '', created_at: '2026-11-26T05:12:00.000Z',
  username: 'ayyappan', account_id: 'acc-1', reference: 'LNNOV9-1', who: 'XXX Traders', party_name: null,
  receipt_paise: null, received_date: null, face_paise: null, cheque_paise: null, other_paise: null, due_date: null,
  found: true, from_cheque: false, undone: false, ...extra,
});
const passed = (extra: Record<string, unknown> = {}) => row({ entity: 'cheque', action: 'passed_confirmed', detail: 'Scheduled 2026-11-26; amount 5000000 paise', ...extra });
const receipt = (extra: Record<string, unknown> = {}) => row({ entity: 'receipt', action: 'recorded', detail: '5000000 paise', receipt_paise: 5000000, received_date: '2026-11-26', ...extra });

test('a passed cheque is listed once, as money received', () => {
  const events = activityEvents([receipt({ from_cheque: true }), passed()]);
  assert.equal(events.length, 1);
  assert.equal(events[0].title, 'Cheque passed');
  assert.equal(events[0].amountPaise, 5000000);
  assert.equal(events[0].isMoney, true);
  assert.equal(events[0].who, 'XXX Traders');
});

test('a manually recorded payment is money, with its received date only when it differs from the entry day', () => {
  const [sameDay] = activityEvents([receipt()]);
  assert.equal(sameDay.title, 'Payment received');
  assert.equal(sameDay.isMoney, true);
  assert.equal(sameDay.receivedOn, null);
  const [earlier] = activityEvents([receipt({ received_date: '2026-11-20' })]);
  assert.equal(earlier.receivedOn, '2026-11-20');
  // 20:00 UTC on the 25th is already the 26th in India
  const [lateNight] = activityEvents([receipt({ created_at: '2026-11-25T20:00:00.000Z' })]);
  assert.equal(lateNight.receivedOn, null);
});

test('undone and reversed payments stay listed but are flagged', () => {
  const [first, second] = activityEvents([passed({ undone: true }), passed()]);
  assert.equal(first.undone, true);
  assert.equal(second.undone, false);
  const [reversal] = activityEvents([row({ entity: 'receipt', action: 'reversed', detail: 'Wrong loan', receipt_paise: 100 })]);
  assert.equal(reversal.title, 'Payment reversed');
  assert.equal(reversal.isMoney, false);
  assert.equal(reversal.note, 'Wrong loan');
});

test('records of a deleted loan are flagged and keep the amount from the log', () => {
  const [event] = activityEvents([passed({ found: false, account_id: null, reference: null, who: null })]);
  assert.equal(event.deleted, true);
  assert.equal(event.amountPaise, 5000000);
  const [loan] = activityEvents([row({ action: 'deleted', detail: 'Deleted loan LNNOV1-1', found: false, account_id: null, reference: null, who: null })]);
  assert.equal(loan.title, 'Loan deleted');
  assert.equal(loan.reference, 'LNNOV1-1');
});

test('other actions read as plain sentences and are not money', () => {
  const events = activityEvents([
    row({ face_paise: 250000000 }),
    row({ entity: 'cheque', action: 'bounced_confirmed', detail: 'Scheduled 2026-11-26; amount 700 paise' }),
    row({ entity: 'cheque', action: 'late_marked', detail: '2026-11-26 -> 2026-12-03; amount 700 paise' }),
    row({ entity: 'cheque', action: 'result_undone', detail: 'Was PASSED; scheduled 2026-11-26; amount 700 paise' }),
    row({ entity: 'bounce_reminder', action: 'collected', other_paise: 700 }),
    row({ entity: 'bounce_reminder', action: 'seen', other_paise: 700 }),
    row({ entity: 'party', action: 'created', detail: 'Kumar', who: null, party_name: 'Kumar', account_id: null, reference: null }),
    row({ entity: 'party', action: 'contacts_updated' }),
    row({ entity: 'something', action: 'brand_new' }),
  ]);
  assert.deepEqual(events.map(e => e.title), ['Loan added', 'Cheque late', 'Cheque late', 'Cheque result undone', 'Bounced cheque marked collected', 'Bounce reminder seen', 'Borrower or partner added', 'something brand new']);
  assert.equal(events[0].amountPaise, 250000000);
  assert.ok(events.every(e => !e.isMoney));
  assert.equal(events[2].note, 'Due 2026-11-26, new date 2026-12-03', 'Late shows where the cheque moved');
  assert.equal(events[6].who, 'Kumar');
});

test('month bounds follow India time', () => {
  assert.deepEqual(monthBounds('2026-11'), ['2026-10-31T18:30:00.000Z', '2026-11-30T18:30:00.000Z']);
  assert.deepEqual(monthBounds('2026-12'), ['2026-11-30T18:30:00.000Z', '2026-12-31T18:30:00.000Z']);
  assert.throws(() => monthBounds('2026-13'));
  assert.throws(() => monthBounds('nonsense'));
});

test('a deleted loan does not list its passed cheque twice', () => {
  const gone = { found: false, account_id: null, reference: null, who: null };
  // the receipt is written just before the cheque event; with both rows deleted only time, user and amount link them
  const events = activityEvents([
    passed({ ...gone, created_at: '2026-11-26T05:12:00.900Z' }),
    receipt({ ...gone, receipt_paise: null, created_at: '2026-11-26T05:12:00.100Z' }),
    receipt({ ...gone, receipt_paise: null, created_at: '2026-11-26T08:00:00.000Z' }),
  ]);
  assert.deepEqual(events.map(e => e.title), ['Cheque passed', 'Payment received'], 'an unrelated later payment stays');
});

test('removal events are not themselves marked as removed', () => {
  const gone = { found: false, account_id: null, reference: null, who: null };
  const events = activityEvents([
    row({ ...gone, action: 'deleted', detail: 'Deleted loan LNNOV1-1' }),
    row({ ...gone, entity: 'document', action: 'deleted' }),
  ]);
  assert.deepEqual(events.map(e => e.deleted), [false, false]);
});

test('part payment saves read as "Part payments updated" and are not money rows', () => {
  const [event] = activityEvents([{ entity: 'installment', action: 'part_payments_saved', detail: '2 part payments', created_at: '2026-12-01T05:00:00.000Z', found: true, username: 'ayyappan' }]);
  assert.equal(event.title, 'Part payments updated');
  assert.equal(event.isMoney, false);
  assert.equal(event.note, '2 part payments');
});

test('only a loan being added is flagged for the Loans added view; a deleted loan is still listed as removed', () => {
  const events = activityEvents([
    row({ face_paise: 250000000 }),
    row({ action: 'updated' }),
    row({ action: 'deleted', detail: 'LNNOV9-2' }),
    row({ face_paise: null, found: false, reference: null, detail: 'LNNOV9-2' }),
    receipt(),
  ]);
  assert.deepEqual(events.map(e => e.isLoanAdded), [true, false, false, true, false]);
  assert.equal(events[3].deleted, true);
});
