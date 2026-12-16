import test from 'node:test';
import assert from 'node:assert/strict';
import { checkLateDate, countedCheques, lateLabel, lateOutcome } from '../src/domain/late-cheques.ts';

test('checkLateDate refuses the same or an earlier date', () => {
  assert.throws(() => checkLateDate('2026-12-05', '2026-12-05'), /must be after/);
  assert.throws(() => checkLateDate('2026-12-05', '2026-12-04'), /must be after/);
  assert.doesNotThrow(() => checkLateDate('2026-12-05', '2026-12-06'));
});

test('countedCheques leaves Late rows out of the count and total', () => {
  const rows = [{ status: 'PENDING', amount_paise: 100 }, { status: 'PASSED', amount_paise: 50 }, { status: 'LATE', amount_paise: 70 }];
  assert.deepEqual(countedCheques(rows), { count: 2, amount: 150 });
  assert.deepEqual(countedCheques([]), { count: 0, amount: 0 });
});

test('lateLabel shows where the cheque moved, or that no date is known yet', () => {
  assert.equal(lateLabel('2026-12-05'), 'Late → 5 DEC');
  assert.equal(lateLabel(null), 'Late · no date yet');
  assert.equal(lateLabel('2026-01-15', true), 'Late -> 15 JAN');
  assert.equal(lateLabel(undefined, true), 'Late - no date yet');
});

test('lateOutcome: paid, waiting on the new date, or no date yet', () => {
  assert.equal(lateOutcome({ paid_paise: 500, installment_amount: 500, new_date: null }), 'PAID');
  assert.equal(lateOutcome({ paid_paise: 500, installment_amount: 500, new_date: '2026-12-09' }), 'PAID');
  assert.equal(lateOutcome({ paid_paise: 100, installment_amount: 500, new_date: '2026-12-09' }), 'PENDING');
  assert.equal(lateOutcome({ paid_paise: 0, installment_amount: 500, new_date: null }), 'NO_DATE');
});
