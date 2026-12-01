import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCollectionSections, filterCollectionSections } from '../src/domain/collections-filter.ts';

const report = {
  date: '2026-12-01', endDate: '2026-12-07', count: 3, amount: 800,
  yetToCollect: { rows: [{ section: 'self', amount_paise: 70 }, { section: 'ganesh', amount_paise: 30 }], count: 2, amount: 100 },
  sections: [
    { key: 'self' as const, label: 'Solo / Joint', rows: [], count: 1, amount: 200 },
    { key: 'ganesh' as const, label: 'Ganesh', rows: [], count: 1, amount: 500 },
    { key: 'trueFinance' as const, label: 'True Finance', rows: [], count: 1, amount: 100 }
  ]
};

test('collection sections: empty or unknown picks everything, known keys keep their order', () => {
  assert.deepEqual(parseCollectionSections(undefined), ['self', 'ganesh', 'trueFinance']);
  assert.deepEqual(parseCollectionSections(''), ['self', 'ganesh', 'trueFinance']);
  assert.deepEqual(parseCollectionSections('bogus'), ['self', 'ganesh', 'trueFinance']);
  assert.deepEqual(parseCollectionSections('trueFinance,self'), ['self', 'trueFinance']);
  assert.deepEqual(parseCollectionSections('ganesh,ganesh'), ['ganesh']);
});

test('filtering keeps only the chosen sections and recomputes the totals', () => {
  const only = filterCollectionSections(report, ['ganesh']);
  assert.deepEqual(only.sections.map(s => s.key), ['ganesh']);
  assert.equal(only.count, 1);
  assert.equal(only.amount, 500);
  const two = filterCollectionSections(report, ['self', 'trueFinance']);
  assert.deepEqual([two.count, two.amount], [2, 300]);
  assert.equal(filterCollectionSections(report, ['self', 'ganesh', 'trueFinance']).amount, 800);
  assert.deepEqual(only.yetToCollect, { rows: [{ section: 'ganesh', amount_paise: 30 }], count: 1, amount: 30 }, 'yet to collect follows the filter');
});
