import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCollectionSections, filterCollectionSections } from '../src/domain/collections-filter.ts';

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const report = {
  date: '2026-12-01', endDate: '2026-12-07', count: 3, amount: 800,
  yetToCollect: { rows: [{ section: 'self', amount_paise: 70 }, { section: A, amount_paise: 30 }], count: 2, amount: 100 },
  sections: [
    { key: 'self', label: 'Solo / Joint', rows: [], count: 1, amount: 200 },
    { key: A, label: 'Agent One', rows: [], count: 1, amount: 500 },
    { key: B, label: 'Agent Two', rows: [], count: 1, amount: 100 }
  ]
};

test('collection sections: self and partner ids are kept, unknown and old keys dropped, empty = all', () => {
  assert.deepEqual(parseCollectionSections(undefined), []);
  assert.deepEqual(parseCollectionSections(''), []);
  assert.deepEqual(parseCollectionSections('bogus,ganesh,trueFinance'), []);
  assert.deepEqual(parseCollectionSections(`${B},self`), [B, 'self']);
  assert.deepEqual(parseCollectionSections(`${A},${A}`), [A]);
});

test('filtering keeps only the chosen sections and recomputes the totals', () => {
  const only = filterCollectionSections(report, [A]);
  assert.deepEqual(only.sections.map(s => s.key), [A]);
  assert.equal(only.count, 1);
  assert.equal(only.amount, 500);
  const two = filterCollectionSections(report, ['self', B]);
  assert.deepEqual([two.count, two.amount], [2, 300]);
  assert.equal(filterCollectionSections(report, []).amount, 800, 'no keys = all');
  assert.deepEqual(only.yetToCollect, { rows: [{ section: A, amount_paise: 30 }], count: 1, amount: 30 }, 'yet to collect follows the filter');
});
