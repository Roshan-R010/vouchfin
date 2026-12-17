import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOutstanding, ownShareOf, parseMonthRange, parseOutstandingSections, type OutstandingLoan } from '../src/domain/outstanding.ts';
import { outstandingPdf } from '../src/outstanding-pdf.ts';
import { safe } from '../src/cheque-pdf.ts';

const L = 100_000_00; // ₹1L in paise
// two Through partners: A = only my money, B = a pool with a money partner
const ids = { a: '11111111-1111-4111-8111-111111111111', b: '22222222-2222-4222-8222-222222222222' };
const loan = (over: Partial<OutstandingLoan>): OutstandingLoan => ({
  id: 'l', reference: 'LNNOV1-1', type: 'SOLO_SELF_MANAGED', status: 'ACTIVE', agreement_date: '2026-11-01',
  face_paise: 10 * L, collected_paise: 0, cancelled_paise: 0, receipt_count: 0, through_partner_id: null, borrower_name: 'AB Traders',
  contributions: [{ id: 'c-own', party_id: 'owner', face_paise: 10 * L }], ...over,
});

test('Solo: owes 10L, pays 1L → 9L outstanding', () => {
  assert.deepEqual(ownShareOf(loan({ collected_paise: L }), 'owner'), { loanDue: 10 * L, loanOwed: 9 * L, ownShare: 10 * L, ownReceived: L, ownOwed: 9 * L });
});

test('Joint: only my share of what the borrower owes', () => {
  // 25L = me 20L + a partner 5L; borrower paid 5L → I received 4L, I am owed 16L of the 20L still owed
  const joint = loan({ type: 'JOINT_SELF_MANAGED', face_paise: 25 * L, collected_paise: 5 * L,
    contributions: [{ id: 'c-own', party_id: 'owner', face_paise: 20 * L }, { id: 'c-sar', party_id: 'saravanan', face_paise: 5 * L }] });
  assert.deepEqual(ownShareOf(joint, 'owner'), { loanDue: 25 * L, loanOwed: 20 * L, ownShare: 20 * L, ownReceived: 4 * L, ownOwed: 16 * L });
  // odd amounts still reconcile to the paisa: share = received + owed
  const odd = ownShareOf({ ...joint, collected_paise: 333_333 }, 'owner')!;
  assert.equal(odd.ownShare, odd.ownReceived + odd.ownOwed);
});

test('Through: cancelled installments are not owed; overpayment never goes negative', () => {
  const through = loan({ type: 'EXTERNAL', through_partner_id: ids.a, cancelled_paise: 2 * L, collected_paise: 3 * L });
  assert.equal(ownShareOf(through, 'owner')!.ownOwed, 5 * L);
  assert.equal(ownShareOf(loan({ collected_paise: 12 * L }), 'owner')!.ownOwed, 0);
  assert.equal(ownShareOf(loan({ contributions: [{ id: 'x', party_id: 'someone', face_paise: 10 * L }] }), 'owner'), null, 'not my loan');
});

test('report: four sections, filters, status and month range', () => {
  const loans = [
    loan({ id: 's1', reference: 'S1', collected_paise: L }),                                                  // solo 9L
    loan({ id: 's2', reference: 'S2', face_paise: 2 * L, status: 'DEFAULTED' }),                              // solo 2L, defaulted still owes
    loan({ id: 's3', reference: 'S3', status: 'COMPLETED' }),                                                  // completed: left out
    loan({ id: 's4', reference: 'S4', collected_paise: 10 * L }),                                              // paid off: left out
    loan({ id: 'j1', reference: 'J1', type: 'JOINT_SELF_MANAGED', face_paise: 4 * L, agreement_date: '2026-09-15',
      contributions: [{ id: 'c-own', party_id: 'owner', face_paise: 3 * L }, { id: 'c-p', party_id: 'p', face_paise: L }] }), // joint 3L
    loan({ id: 'g1', reference: 'G1', type: 'EXTERNAL', through_partner_id: ids.a, manager_name: 'Agent One', face_paise: 5 * L }),         // agent A 5L, untracked
    loan({ id: 't1', reference: 'T1', type: 'EXTERNAL', through_partner_id: ids.b, manager_name: 'Agent Two', face_paise: 6 * L, receipt_count: 1, collected_paise: 0,
      contributions: [{ id: 'c-own', party_id: 'owner', face_paise: 4 * L }, { id: 'c-g', party_id: 'partner', face_paise: 2 * L }] }), // TF 4L
  ];
  const all = buildOutstanding(loans, 'owner', parseOutstandingSections(''), null);
  assert.deepEqual(all.sections.map(s => [s.key, s.count, s.owed]), [['solo', 2, 11 * L], ['joint', 1, 3 * L], [ids.a, 1, 5 * L], [ids.b, 1, 4 * L]]);
  assert.equal(all.owed, 23 * L);
  assert.deepEqual(all.sections[0].rows.map(r => r.reference), ['S1', 'S2'], 'largest owed first');
  assert.equal(all.sections[2].rows[0].untracked, true);
  assert.equal(all.sections[3].rows[0].untracked, false);
  assert.equal(all.sections[0].share, all.sections[0].received + all.sections[0].owed);
  assert.deepEqual(all.sections.map(s => s.label), ['Solo', 'Joint', 'Through · Agent One', 'Through · Agent Two'], 'one section per Through partner, by name');

  const aOnly = buildOutstanding(loans, 'owner', parseOutstandingSections(ids.a), null);
  assert.deepEqual([aOnly.sections.map(s => s.key), aOnly.owed], [[ids.a], 5 * L]);

  const september = buildOutstanding(loans, 'owner', parseOutstandingSections('solo,joint'), parseMonthRange('2026-09', '2026-09'));
  assert.deepEqual([september.count, september.owed], [1, 3 * L]);
});

test('filter parsing', () => {
  assert.deepEqual(parseOutstandingSections(null), [], 'nothing asked = all');
  assert.deepEqual(parseOutstandingSections(`${ids.b},solo,bogus,ganesh,trueFinance`), [ids.b, 'solo'], 'unknown and old keys ignored');
  assert.equal(parseMonthRange('', ''), null);
  assert.deepEqual(parseMonthRange('2026-11', '2026-02'), { from: '2026-02', to: '2026-11', start: '2026-02-01', end: '2026-11-30' }, 'swapped, inclusive');
  assert.equal(parseMonthRange('2024-02', null)!.end, '2024-02-29', 'one month, leap year');
  assert.throws(() => parseMonthRange('2026-13', '2026-12'), /YYYY-MM/);
});

test('PDF: sections, totals, filters line', () => {
  const report = buildOutstanding([
    loan({ id: 's1', reference: 'S1', collected_paise: L }),
    loan({ id: 'g1', reference: 'G1', type: 'EXTERNAL', through_partner_id: ids.a, manager_name: 'Agent One', face_paise: 5 * L }),
  ], 'owner', parseOutstandingSections(`solo,${ids.a}`), parseMonthRange('2026-11', '2026-11'));
  const text = outstandingPdf(report, '2026-12-05').toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  for (const piece of ['OUTSTANDING AMOUNT', 'Loans started Nov 2026', 'Solo, Through - Agent One', 'Solo total', 'Through - Agent One total', 'Overall', 'Total outstanding', '14,00,000.00', 'No collections recorded'])
    assert.ok(text.includes(piece), piece);
  const empty = outstandingPdf(buildOutstanding([], 'owner', parseOutstandingSections(''), null), '2026-12-05').toString('latin1');
  assert.ok(empty.includes('Nothing is owed in this selection.') && empty.includes('All loans'));
});

test('PDF text: a name can never close the string and add drawing commands', () => {
  const B = String.fromCharCode(92); // one backslash, spelled out so no shell or editor can eat it
  assert.equal(safe('AB (Pvt) Ltd'), `AB ${B}(Pvt${B}) Ltd`);
  assert.equal(safe('x) Tj 0 0 1 rg (y'), `x${B}) Tj 0 0 1 rg ${B}(y`);
  assert.equal(safe(`a${B}b`), `a${B}${B}b`);
  const report = buildOutstanding([loan({ id: 'h', reference: 'H1', borrower_name: 'Evil) Tj (Fake 99,99,999' })], 'owner', parseOutstandingSections(''), null);
  const text = outstandingPdf(report, '2026-12-05').toString('latin1');
  assert.ok(text.includes(`(Evil${B}) Tj ${B}(Fake 99,99,999) Tj`), 'the whole name stays inside one string');
});

test('Detailed groups a borrower\'s loans into one line; Short PDF has only the type totals', () => {
  const report = buildOutstanding([
    loan({ id: 'a', reference: 'A1', borrower_id: 'p1', borrower_name: 'AB Traders', collected_paise: L }),   // 9L
    loan({ id: 'b', reference: 'B1', borrower_id: 'p1', borrower_name: 'AB Traders', face_paise: 2 * L, status: 'DEFAULTED' }), // 2L
    loan({ id: 'c', reference: 'C1', borrower_id: 'p2', borrower_name: 'CD Stores', face_paise: 3 * L }),      // 3L
  ], 'owner', parseOutstandingSections('solo'), null);
  assert.deepEqual(report.sections[0].parties.map(p => [p.name, p.loans, p.owed, p.defaulted]), [['AB Traders', 2, 11 * L, true], ['CD Stores', 1, 3 * L, false]]);
  const detailed = outstandingPdf(report, '2026-12-05').toString('latin1');
  assert.ok(detailed.includes('(AB Traders)') && detailed.includes('(11,00,000.00)') && detailed.includes('2 loans') && detailed.includes('Detailed'));
  const short = outstandingPdf(report, '2026-12-05', 'short').toString('latin1');
  assert.ok(short.includes('Outstanding by type') && short.includes('Total outstanding') && short.includes('Short'));
  assert.ok(!short.includes('AB Traders'), 'no party lines in Short');
});

test('Joint with 2 and 3 partners: only my share, and every share adds up to the paisa', () => {
  // 30L: me 15L, A 10L, B 5L (2 partners); borrower paid 6L → I received 3L, I am owed 12L
  const two = loan({ type: 'JOINT_SELF_MANAGED', face_paise: 30 * L, collected_paise: 6 * L, contributions: [
    { id: 'c-own', party_id: 'owner', face_paise: 15 * L }, { id: 'c-a', party_id: 'a', face_paise: 10 * L }, { id: 'c-b', party_id: 'b', face_paise: 5 * L }] });
  assert.deepEqual(ownShareOf(two, 'owner'), { loanDue: 30 * L, loanOwed: 24 * L, ownShare: 15 * L, ownReceived: 3 * L, ownOwed: 12 * L });
  // 10L split four ways, me 4L + three partners 2L each; borrower paid an odd ₹1,00,001
  const contributions = [{ id: 'c-own', party_id: 'owner', face_paise: 4 * L }, { id: 'c-a', party_id: 'a', face_paise: 2 * L }, { id: 'c-b', party_id: 'b', face_paise: 2 * L }, { id: 'c-c', party_id: 'c', face_paise: 2 * L }];
  const three = loan({ type: 'JOINT_SELF_MANAGED', face_paise: 10 * L, collected_paise: 100_001_00, contributions });
  const mine = ownShareOf(three, 'owner')!;
  assert.equal(mine.ownShare, 4 * L);
  assert.equal(mine.ownReceived, 40_000_40, 'my 40% of ₹1,00,001');
  assert.equal(mine.ownOwed, 4 * L - 40_000_40);
  // the partners' pieces + mine give back the whole loan, to the paisa
  const everyone = contributions.map(c => ownShareOf(three, c.party_id)!);
  assert.equal(everyone.reduce((n, s) => n + s.ownReceived, 0), 100_001_00);
  assert.equal(everyone.reduce((n, s) => n + s.ownOwed, 0), three.face_paise as number - 100_001_00);
});

test("Through pool with a half partner: total, your share and partners' share; Overall counts only yours", () => {
  // 5L through Agent Two, 2.5L mine + 2.5L a money partner; 1L came back
  const tf = loan({ id: 't1', reference: 'T1', type: 'EXTERNAL', through_partner_id: ids.b, manager_name: 'Agent Two', face_paise: 5 * L,
    collected_paise: L, receipt_count: 1, contributions: [{ id: 'c-own', party_id: 'owner', face_paise: 2.5 * L }, { id: 'c-g', party_id: 'partner', face_paise: 2.5 * L }] });
  const solo = loan({ id: 's1', reference: 'S1', face_paise: 2 * L });
  const report = buildOutstanding([tf, solo], 'owner', parseOutstandingSections(''), null);
  const section = report.sections.find(s => s.key === ids.b)!;
  assert.equal(section.through, true);
  assert.deepEqual([section.loanOwed, section.owed, section.parties[0].loanOwed, section.parties[0].owed], [4 * L, 2 * L, 4 * L, 2 * L]);
  assert.equal(report.owed, 4 * L, 'overall = solo 2L + my 2L, not the pool 4L');
  const own = report.sections.find(s => s.key === 'solo')!;
  assert.equal(own.loanOwed, own.owed, 'own loans: total = my share');
  assert.equal(own.through, false);

  const text = outstandingPdf(report, '2026-12-09').toString('latin1');
  for (const piece of ['TOTAL', 'YOUR SHARE', "PARTNERS' SHARE", '4,00,000.00', '2,00,000.00', "Partners' share 2,00,000.00"]) assert.ok(text.includes(piece), piece);
  // a Through loan that is all mine shows the partners' share as 0
  const allMine = buildOutstanding([{ ...tf, contributions: [{ id: 'c-own', party_id: 'owner', face_paise: 5 * L }] }], 'owner', parseOutstandingSections(ids.b), null);
  assert.deepEqual([allMine.sections[0].loanOwed, allMine.sections[0].owed], [4 * L, 4 * L]);
});
