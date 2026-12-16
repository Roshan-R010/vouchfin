import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyAccount, throughArrangement, throughPartnerPutsMoneyIn } from '../src/domain/accounts.ts';
import { calculateLoan, contributions } from '../src/domain/money.ts';

test('Through arrangement comes from the loan: no money partners = own stake, any = pool', () => {
  assert.equal(throughArrangement(0), 'OWN_STAKE_EXTERNALLY_MANAGED');
  assert.equal(throughArrangement(1), 'MANAGED_POOL');
  assert.equal(throughArrangement(2), 'MANAGED_POOL');
});

test('any partner can be the one a Through loan goes through; they never put money in', () => {
  const base = { type: 'EXTERNAL' as const, ownerId: 'owner', hasSchedule: false, externalManagerId: 'agent' };
  assert.deepEqual(classifyAccount({ ...base, arrangement: throughArrangement(0), contributorIds: ['owner'] }), {
    scope: 'PERSONAL_STAKE_FACE', businessEligible: false, scheduleRequired: false, physicalChequesAllowed: false
  });
  for (const ids of [['owner', 'p1'], ['owner', 'p1', 'p2']]) {
    const result = classifyAccount({ ...base, arrangement: throughArrangement(ids.length - 1), contributorIds: ids });
    assert.equal(result.scope, 'POOL_FACE');
    assert.equal(result.businessEligible, false);
    assert.equal(result.scheduleRequired, false);
  }
  assert.throws(() => classifyAccount({ ...base, arrangement: 'OWN_STAKE_EXTERNALLY_MANAGED', contributorIds: ['owner', 'p1'] }));
  assert.throws(() => classifyAccount({ ...base, arrangement: 'MANAGED_POOL', contributorIds: ['owner', 'agent'] }), /cannot put money in/);
});

test('five-lakh Through pool divides face, net capital and profit in paise', () => {
  const loan = calculateLoan(50_000_000n, 17n, 1n, 'half-up');
  assert.deepEqual(loan, { face: 50_000_000n, interest: 8_500_000n, netCash: 41_500_000n, expectedGrossProfit: 8_500_000n });
  const shares = contributions(loan, 'FACE_SHARE', [{ id: 'owner', amount: 25_000_000n }, { id: 'partner', amount: 25_000_000n }]);
  assert.deepEqual(shares, [
    { id: 'owner', face: 25_000_000n, netCash: 20_750_000n, expectedProfit: 4_250_000n },
    { id: 'partner', face: 25_000_000n, netCash: 20_750_000n, expectedProfit: 4_250_000n }
  ]);
  assert.deepEqual(contributions(loan, 'NET_CASH', [{ id: 'owner', amount: 20_750_000n }, { id: 'partner', amount: 20_750_000n }]), shares);
});

test('changing only the partner a loan goes through is refused when that partner already put money in', () => {
  // nothing about partners sent: the stored money partners stay, so check them
  assert.equal(throughPartnerPutsMoneyIn('p2', undefined, ['owner', 'p2']), true);
  assert.equal(throughPartnerPutsMoneyIn('p3', undefined, ['owner', 'p2']), false);
  // partners sent: they replace the stored ones (or equal them), so check what was sent
  assert.equal(throughPartnerPutsMoneyIn('p2', ['p2'], ['owner', 'p2']), true);
  assert.equal(throughPartnerPutsMoneyIn('p2', [], ['owner', 'p2']), false, 'the Edit form drops that partner row');
});
