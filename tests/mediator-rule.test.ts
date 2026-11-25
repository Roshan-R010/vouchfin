import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateLoan, applyMediatorCommission, contributions } from '../src/domain/money.ts';

test('mediator rule: 15L, 19% interest, 1% mediator', () => {
  const loan = calculateLoan(150000000n, 19n, 1n, 'half-up');
  const r = applyMediatorCommission(loan, 1n, 1n, 'half-up');
  assert.equal(r.effectiveLoan.interest, 28500000n);            // interest / profit 2,85,000
  assert.equal(r.effectiveLoan.netCash, 121500000n);            // total you pay 12,15,000
  assert.equal(r.commission, 1500000n);                         // mediator 15,000
  assert.equal(r.effectiveLoan.netCash - r.commission, 120000000n); // amount given 12,00,000
});

test('mediator rule: no mediator leaves the loan unchanged', () => {
  const loan = calculateLoan(150000000n, 19n, 1n, 'half-up');
  const r = applyMediatorCommission(loan, 0n, 1n, 'half-up');
  assert.equal(r.commission, 0n);
  assert.deepEqual(r.effectiveLoan, loan);
});

test('mediator rule: joint partners split total you pay and profit by cash invested', () => {
  const r = applyMediatorCommission(calculateLoan(150000000n, 19n, 1n, 'half-up'), 1n, 1n, 'half-up');
  const shares = contributions(r.effectiveLoan, 'NET_CASH', [{ id: 'a', amount: 60750000n }, { id: 'g', amount: 60750000n }]);
  assert.deepEqual(shares.map(s => [s.netCash, s.expectedProfit]), [[60750000n, 14250000n], [60750000n, 14250000n]]);
});

test('mediator rule: mediator amount cannot use up all the money', () => {
  assert.throws(() => applyMediatorCommission(calculateLoan(100000n, 99n, 1n, 'half-up'), 99n, 1n, 'half-up'), /too high/);
});
