import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, transaction, one, all } from '../src/prisma-db.ts';
import {
  uuid, now, today, shiftDate, createAccount, accountView, chequeList, businessDashboard, borrowerProfile,
  confirmChequeResult, confirmChequeResults, markChequeLate, addRedeposit, resetChequeResult, syncPartMode,
} from '../src/service.prisma.ts';
import { chequeDepositPdf } from '../src/cheque-pdf.ts';

// Everything below rolls back. Each test stands in its own owner (the rollback restores the real one).
async function setup(label: string, count: number, firstDate: string) {
  const owner = uuid(), borrower = uuid();
  await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', owner, `late-${label}-` + owner.slice(0, 8), 'test-only', now());
  await run(db, 'UPDATE parties SET is_owner=false WHERE is_owner=true');
  await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at,is_owner) VALUES (?,?,?,?,?,?,?,?)', owner, 'Owner', 'PERSON', 'OWNER,INVESTOR', '', '', now(), true);
  await run(db, 'INSERT INTO parties (id,name,kind,roles,phone,notes,created_at) VALUES (?,?,?,?,?,?,?)', borrower, 'Late Borrower ' + label, 'PERSON', 'BORROWER', '', '', now());
  const loan = await createAccount({ type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: borrower, face: String(5000 * count), rate: '10', agreementDate: shiftDate(firstDate, -1) < today() ? shiftDate(firstDate, -1) : today(), schedule: { mode: 'COUNT', count, firstDate, intervalDays: 7 }, basis: 'FACE_SHARE', partners: [], ownerCashSource: 'OUTSIDE' }, owner);
  const cheques = await all(db, 'SELECT c.id,c.installment_id,c.scheduled_date,c.amount_paise FROM cheques c JOIN installments i ON i.id=c.installment_id WHERE c.account_id=? ORDER BY i.sequence_no', loan.id);
  return { owner, borrower, loan, cheques };
}
const rolledBack = async (fn: () => Promise<void>) => {
  try { await transaction(db, async () => { await fn(); throw new Error('ROLLBACK_CHECK'); }, 60000); }
  catch (err: any) { if (err.message !== 'ROLLBACK_CHECK') throw err; }
};
const cheque = (id: string) => one(db, 'SELECT * FROM cheques WHERE id=?', id);
const followUp = (id: string) => one(db, 'SELECT * FROM cheques WHERE replaces_cheque_id=?', id);

test('mark Late with a new date: the open amount moves to a new cheque; the late one is a locked reference', async () => {
  const day = today();
  await rolledBack(async () => {
    const { owner, loan, cheques: [c1] } = await setup('date', 2, shiftDate(day, -7));
    await assert.rejects(markChequeLate(c1.id, owner, c1.scheduled_date), /must be after/, 'same date refused');
    const late = await markChequeLate(c1.id, owner, shiftDate(day, 2));
    const marked = await cheque(c1.id);
    assert.deepEqual([marked.status, marked.late_marked_on], ['LATE', day]);
    const next = await followUp(c1.id);
    assert.deepEqual([next.id, next.status, next.scheduled_date, Number(next.amount_paise)], [late.newChequeId, 'PENDING', shiftDate(day, 2), Number(c1.amount_paise)]);
    assert.ok(await one(db, "SELECT id FROM audit_events WHERE entity='cheque' AND entity_id=? AND action='late_marked'", c1.id));
    // locked: no Passed, no second Late, no second new date; nothing written to reminders or the bell
    await assert.rejects(confirmChequeResult(c1.id, 'PASSED', owner), /Add a new date/);
    await assert.rejects(markChequeLate(c1.id, owner), /already marked Late/);
    await assert.rejects(addRedeposit(c1.id, shiftDate(day, 4), owner), /already has a new date/);
    assert.equal(await one(db, 'SELECT id FROM bounce_reminders WHERE cheque_id=?', c1.id), undefined);
    // the loan page: the new cheque is current, the late one sits behind it
    const row = (await accountView(loan.id)).installments.find((i: any) => i.id === c1.installment_id);
    assert.deepEqual([row.cheque_id, row.cheque_date, row.earlier_cheques.map((c: any) => [c.id, c.status, c.late_marked_on])], [next.id, shiftDate(day, 2), [[c1.id, 'LATE', day]]]);
    // the follow-up can itself be Late again
    await markChequeLate(next.id, owner, shiftDate(day, 9));
    assert.equal((await followUp(next.id)).scheduled_date, shiftDate(day, 9));
  });
});

test('mark Late with no date, even before it is due; add the date later; Undo Late', async () => {
  const day = today();
  await rolledBack(async () => {
    const { owner, cheques: [, c2] } = await setup('nodate', 2, shiftDate(day, -3)); // c2 is due in 4 days
    assert.ok(c2.scheduled_date > day);
    await markChequeLate(c2.id, owner);
    assert.equal((await cheque(c2.id)).status, 'LATE');
    assert.equal(await followUp(c2.id), undefined, 'no date yet: no new cheque');
    assert.ok((await chequeList('followup')).rows.some((r: any) => r.id === c2.id), 'waits in follow-up');
    await assert.rejects(addRedeposit(c2.id, c2.scheduled_date, owner), /must be after/);
    const next = await addRedeposit(c2.id, shiftDate(c2.scheduled_date, 3), owner);
    assert.ok(!(await chequeList('followup')).rows.some((r: any) => r.id === c2.id), 'has a date: leaves follow-up');
    // Undo Late refuses while the new date has a result; otherwise removes it
    await confirmChequeResult(next.id, 'PASSED', owner);
    await assert.rejects(resetChequeResult(c2.id, owner), /Undo those first/);
    await resetChequeResult(next.id, owner);
    await resetChequeResult(c2.id, owner);
    assert.equal(await cheque(next.id), undefined, 'empty new date removed');
    const back = await cheque(c2.id);
    assert.deepEqual([back.status, back.late_marked_on], ['PENDING', null]);
  });
});

test('bulk Late takes one optional new date for every selected cheque, all or nothing', async () => {
  const day = today();
  await rolledBack(async () => {
    const { owner, cheques } = await setup('bulk', 3, shiftDate(day, -14));
    await assert.rejects(confirmChequeResults([cheques[0].id, cheques[2].id], 'LATE', owner, undefined, cheques[1].scheduled_date), /must be after/);
    assert.equal((await cheque(cheques[0].id)).status, 'PENDING', 'nothing half-done');
    const result = await confirmChequeResults([cheques[0].id, cheques[1].id], 'LATE', owner, undefined, shiftDate(day, 5));
    assert.equal(result.count, 2);
    for (const c of cheques.slice(0, 2)) {
      assert.equal((await cheque(c.id)).status, 'LATE');
      assert.equal((await followUp(c.id)).scheduled_date, shiftDate(day, 5));
    }
    await confirmChequeResults([cheques[2].id], 'LATE', owner);
    assert.equal(await followUp(cheques[2].id), undefined);
  });
});

test('Cheque Schedule lists a Late cheque on its old date without counting it; the business dashboard counts Late with no date', async () => {
  const day = today();
  await rolledBack(async () => {
    const baseline = await businessDashboard();
    const { owner, loan, cheques: [c1, c2] } = await setup('schedule', 2, day);
    await markChequeLate(c1.id, owner, shiftDate(day, 3));
    await markChequeLate(c2.id, owner);
    const ours = (rows: any[]) => rows.filter(r => r.account_id === loan.id);
    const before = await chequeList('schedule', day, shiftDate(day, 7));
    const rows = ours(before.rows);
    assert.deepEqual(rows.map(r => [r.scheduled_date, r.status, r.late_new_date]), [[day, 'LATE', shiftDate(day, 3)], [shiftDate(day, 3), 'PENDING', null], [shiftDate(day, 7), 'LATE', null]]);
    const pdf = chequeDepositPdf({ ...before, rows, count: 1, amount: rows[1].amount_paise }).toString('ascii');
    assert.match(pdf, /Late -> /);
    assert.match(pdf, /Late - no date yet/);
    const worklist = await chequeList('today', day, shiftDate(day, 7));
    assert.equal(ours(worklist.rows).length, 3, 'the worklist shows the Late rows too');
    const unmarked = await chequeList('today', day, day);
    assert.equal(unmarked.count, unmarked.rows.filter((r: any) => r.status !== 'LATE').length, 'Late never in the count');
    const summary = await businessDashboard();
    assert.equal(summary.metrics.late.count - baseline.metrics.late.count, 1, 'only the Late cheque with no new date');
  });
});

test('borrower history keeps every Late; older bounced-then-passed data returns to Late on Undo Passed', async () => {
  const day = today();
  await rolledBack(async () => {
    const { owner, borrower, cheques: [c1, c2] } = await setup('history', 2, shiftDate(day, -7));
    const late = await markChequeLate(c1.id, owner, day);
    await confirmChequeResult(late.newChequeId!, 'PASSED', owner);
    const profile = await borrowerProfile(borrower);
    assert.equal(profile.overview.lateChequeCount, 1);
    assert.deepEqual(profile.lateCheques.map((c: any) => [c.cheque_date, c.late_marked_on, c.new_date, c.outcome]), [[c1.scheduled_date, day, day, 'PAID']]);
    // older data, as the migration leaves it: passed after a bounce, late_marked_on kept from the reminder
    await confirmChequeResult(c2.id, 'PASSED', owner);
    await run(db, 'UPDATE cheques SET late_marked_on=? WHERE id=?', shiftDate(day, -1), c2.id);
    const undone = await resetChequeResult(c2.id, owner);
    assert.equal(undone.status, 'LATE');
    assert.equal((await cheque(c2.id)).late_marked_on, shiftDate(day, -1));
    // older data part-paid without a new date goes back to Late when the parts are cleared
    await run(db, "UPDATE cheques SET status='SET_ASIDE' WHERE id=?", c2.id);
    await syncPartMode(c2.installment_id);
    assert.equal((await cheque(c2.id)).status, 'LATE');
  });
});

test('migration: BOUNCED becomes LATE and keeps when it happened', async () => {
  const sql = (await import('node:fs')).readFileSync(new URL('../prisma/migrations/20261216_cheque_late/migration.sql', import.meta.url), 'utf8');
  assert.match(sql, /SET "status" = 'LATE'/);
  assert.match(sql, /COALESCE\("late_marked_on", "result_confirmed_on", "scheduled_date"\)/);
  assert.match(sql, /CHECK \(status IN \('PENDING','PASSED','LATE','SET_ASIDE'\)\)/);
  assert.doesNotMatch(sql, /DROP TABLE|DELETE FROM/i, 'reminder and bell data kept');
  const columns = await all(db, "SELECT column_name FROM information_schema.columns WHERE table_name='cheques' AND column_name='late_marked_on'");
  assert.equal(columns.length, 1);
  assert.equal(Number((await one(db, "SELECT COUNT(*) count FROM cheques WHERE status='BOUNCED'")).count), 0);
  await db.$disconnect();
});
