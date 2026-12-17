// One lender's working week, driven through the real service layer against a real
// Postgres. This is what proves the SQL itself, which type checking cannot: every table
// name, column and join on the paths a lender actually uses.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDatabase, createTestBusiness, type TestDatabase } from './helpers/test-db.ts';
import { withBusiness, one, all } from '../src/database.ts';
import {
  today, createAccount, accountView, updateAccount, recordReceipt,
  confirmChequeResult, markChequeLate, addRedeposit, resetChequeResult, savePartPayments,
  setInstallmentDecision, undoInstallmentPassed, setInstallmentDate, setInstallmentReceivedDate,
  closeLoan, businessDashboard, collectionsForecast, collectionsDetail, chequeList,
  personalDashboard, listThroughPartners, saveContacts, listContacts, borrowerProfile,
  listEmployees, inviteEmployee,
} from '../src/service.prisma.ts';
import { getBusinessSettings, saveBusinessSettings } from '../src/business-settings.ts';
import { businessAnalytics } from '../src/business-analytics.ts';
import { personalAnalytics } from '../src/personal-analytics.ts';
import { outstandingReport } from '../src/outstanding.ts';
import { expectedCollections } from '../src/expected-collections.ts';
import { throughPendingInstallments } from '../src/through-pending.ts';
import { activityFeed } from '../src/activity.ts';
import { loanListRows, partyLoans } from '../src/loan-list.ts';

let db: TestDatabase;
let lender: { businessId: string; userId: string; ownerPartyId: string };
/** Everything in this file happens inside one lender, as its owner. */
const asLender = <T>(fn: () => Promise<T>) => withBusiness({ businessId: lender.businessId, userId: lender.userId }, fn);

const day = (offset: number) => {
  const d = new Date(`${today()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};

before(async () => {
  db = await startTestDatabase();
  lender = await createTestBusiness(db, 'Ramesh Finance');
});
after(async () => { await db.stop(); });

// --- the people ------------------------------------------------------------

let borrowerId = '', partnerId = '', companyId = '', staffBorrowerId = '';

test('the directory holds borrowers, partners and companies', async () => {
  await asLender(async () => {
    const add = async (name: string, roles: string, kind = 'PERSON', organizationId: string | null = null) =>
      (await one(`INSERT INTO parties (name,kind,roles,organization_id) VALUES (?,?,?,?) RETURNING id`, name, kind, roles, organizationId)).id;
    companyId = await add('Kumar Traders', 'BORROWER', 'ORGANIZATION');
    borrowerId = await add('Selvam', 'BORROWER', 'PERSON', companyId);
    partnerId = await add('Partner One', 'INVESTOR');
    staffBorrowerId = await add('Anand', 'BORROWER');

    await saveContacts(borrowerId, [
      { label: 'Mobile', phoneNumber: '9876500000', isPrimary: true },
      { label: 'Office', phoneNumber: '0442200000' },
    ], lender.userId);
    const contacts = await listContacts(borrowerId);
    assert.equal(contacts.length, 2);
    assert.equal(contacts.filter(c => c.is_primary).length, 1, 'exactly one number is the primary');
  });
});

// --- Solo: the owner's own money -------------------------------------------

let soloId = '';

test('a Solo loan deducts its interest up front and creates one cheque per installment', async () => {
  await asLender(async () => {
    const loan = await createAccount({
      type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: companyId,
      face: '2500000', rate: '17', agreementDate: day(-14), basis: 'FACE_SHARE', partners: [],
      schedule: { mode: 'COUNT', count: 10, firstDate: day(-7), intervalDays: 7 },
    }, lender.userId);
    soloId = loan.id;
    assert.match(loan.reference, /^LN[A-Z]{3}\d{1,2}-1$/, 'the reference reads like LNDEC3-1');

    const view = await accountView(soloId);
    assert.equal(Number(view.account.face_paise), 2500000_00);
    assert.equal(Number(view.account.interest_paise), 425000_00, '25L at 17% is 4,25,000 interest');
    assert.equal(Number(view.account.net_paise), 2075000_00, 'so 20,75,000 is laid out');
    assert.equal(view.installments.length, 10);
    assert.equal(view.installments.reduce((n, i) => n + Number(i.amount_paise), 0), 2500000_00,
      'installments add up to the full loan amount');
    assert.ok(view.installments.every(i => i.cheque_id), 'every installment has a cheque');
    assert.equal(view.contributions.length, 1, 'the owner is the only contributor');
    assert.equal(Number(view.contributions[0].face_paise), 2500000_00);
  });
});

test('a passed cheque records the money and reduces what is owed', async () => {
  await asLender(async () => {
    const before = await accountView(soloId);
    const first = before.installments[0];
    await confirmChequeResult(first.cheque_id, 'PASSED', lender.userId, day(-7));

    const after = await accountView(soloId);
    assert.equal(after.installments[0].cheque_status, 'PASSED');
    assert.equal(Number(after.collected_paise), Number(first.amount_paise));
    assert.equal(after.installments[0].received_on, day(-7), 'and shows when it came in');
  });
});

test('the received date of a passed installment can be corrected', async () => {
  await asLender(async () => {
    const view = await accountView(soloId);
    await setInstallmentReceivedDate(view.installments[0].id, day(-6), lender.userId);
    const after = await accountView(soloId);
    assert.equal(after.installments[0].received_on, day(-6));
    assert.equal(Number(after.collected_paise), Number(view.installments[0].amount_paise),
      'moving the date must not change the amount collected');
  });
});

test('a late cheque stays as a reference and its new date behaves like any other', async () => {
  await asLender(async () => {
    const view = await accountView(soloId);
    const second = view.installments[1];
    await markChequeLate(second.cheque_id, lender.userId);

    let after = await accountView(soloId);
    assert.equal(after.installments[1].cheque_status, 'LATE');
    assert.equal(after.installments[1].late_on, today(), 'the day Late was pressed is kept');

    const redeposit = await addRedeposit(second.cheque_id, day(7), lender.userId);
    after = await accountView(soloId);
    assert.equal(after.installments[1].cheque_id, redeposit.id, 'the new cheque is now the current one');
    assert.equal(after.installments[1].cheque_status, 'PENDING');
    assert.equal(after.installments[1].earlier_cheques.length, 1, 'the late one is kept as history');
    assert.equal(after.installments[1].earlier_cheques[0].status, 'LATE');
    assert.equal(Number(after.installments[1].amount_paise), Number(second.amount_paise),
      'the installment total never changes');
  });
});

test('an installment can be paid in parts, and the cheque steps aside while it is', async () => {
  await asLender(async () => {
    const view = await accountView(soloId);
    const third = view.installments[2];
    const half = (Number(third.amount_paise) / 200).toFixed(2);
    await savePartPayments(third.id, [{ receivedDate: day(-2), amount: half }], lender.userId);

    const after = await accountView(soloId);
    assert.equal(after.installments[2].cheque_status, 'SET_ASIDE', 'so it drops off the deposit lists');
    assert.equal(after.installments[2].part_payments.length, 1);
    assert.equal(Number(after.installments[2].paid_paise), Number(third.amount_paise) / 2);

    // clearing the parts puts the cheque back
    await savePartPayments(third.id, [], lender.userId);
    const cleared = await accountView(soloId);
    assert.equal(cleared.installments[2].cheque_status, 'PENDING');
    assert.equal(cleared.installments[2].part_payments.length, 0);
  });
});

test('a mistaken Passed can be undone', async () => {
  await asLender(async () => {
    const view = await accountView(soloId);
    const fourth = view.installments[3];
    await confirmChequeResult(fourth.cheque_id, 'PASSED', lender.userId, today());
    const paid = await accountView(soloId);
    const collectedWhenPaid = Number(paid.collected_paise);

    await resetChequeResult(fourth.cheque_id, lender.userId);
    const undone = await accountView(soloId);
    assert.equal(undone.installments[3].cheque_status, 'PENDING');
    assert.equal(Number(undone.collected_paise), collectedWhenPaid - Number(fourth.amount_paise),
      'the money is taken back off the loan');
  });
});

test('an unpaid installment can be moved to another date', async () => {
  await asLender(async () => {
    const view = await accountView(soloId);
    const fifth = view.installments[4];
    await setInstallmentDate(fifth.id, day(21), lender.userId);
    const after = await accountView(soloId);
    assert.equal(after.installments[4].due_date, day(21));
    assert.equal(after.installments[4].cheque_date, day(21), 'its cheque follows the new date');
  });
});

// --- Joint: the owner and a partner together --------------------------------

test('a Joint loan splits the amount, the cash and the interest between contributors', async () => {
  await asLender(async () => {
    const loan = await createAccount({
      type: 'JOINT_SELF_MANAGED', arrangement: 'NONE', borrowerId,
      face: '1000000', rate: '15', agreementDate: day(-10), basis: 'FACE_SHARE',
      partners: [{ partyId: partnerId, amount: '400000' }],
      partnerCustody: [{ partyId: partnerId, custody: 'NEW_HELD' }],
      schedule: { mode: 'COUNT', count: 5, firstDate: day(3), intervalDays: 7 },
    }, lender.userId);

    const view = await accountView(loan.id);
    assert.equal(view.contributions.length, 2);
    const byParty = Object.fromEntries(view.contributions.map(c => [c.party_id, c]));
    assert.equal(Number(byParty[lender.ownerPartyId].face_paise), 600000_00, 'the owner takes the remainder');
    assert.equal(Number(byParty[partnerId].face_paise), 400000_00);
    assert.equal(
      view.contributions.reduce((n, c) => n + Number(c.face_paise), 0), 1000000_00,
      'the shares reconcile to the loan amount exactly',
    );
    assert.equal(
      view.contributions.reduce((n, c) => n + Number(c.profit_paise), 0), Number(view.account.interest_paise),
      'and the interest splits to the paisa',
    );
  });
});

// --- Through: lent through a partner who collects ----------------------------

let throughId = '';

test('a Through loan has no cheques and is settled installment by installment', async () => {
  await asLender(async () => {
    const loan = await createAccount({
      type: 'EXTERNAL', managerId: partnerId, face: '500000', rate: '12',
      agreementDate: day(-5), basis: 'FACE_SHARE', partners: [],
      schedule: { mode: 'COUNT', count: 4, firstDate: day(-1), intervalDays: 30 },
    }, lender.userId);
    throughId = loan.id;

    const view = await accountView(throughId);
    assert.equal(view.account.arrangement, 'OWN_STAKE_EXTERNALLY_MANAGED', 'no partner money means own stake');
    assert.equal(view.account.through_partner_id, partnerId);
    assert.equal(await one('SELECT count(*) n FROM cheques WHERE loan_id=?', throughId).then(r => Number(r.n)), 0,
      'Through loans never get cheques');

    await setInstallmentDecision(view.installments[0].id, 'PASSED', lender.userId, today());
    let after = await accountView(throughId);
    assert.equal(Number(after.collected_paise), Number(view.installments[0].amount_paise));

    await undoInstallmentPassed(view.installments[0].id, lender.userId);
    after = await accountView(throughId);
    assert.equal(Number(after.collected_paise), 0, 'and Passed can be undone');

    await setInstallmentDecision(view.installments[1].id, 'CANCELLED', lender.userId);
    after = await accountView(throughId);
    assert.equal(after.installments[1].decision, 'CANCELLED', 'a cancelled installment expects no money');
  });

  await asLender(async () => {
    const partners = await listThroughPartners();
    assert.deepEqual(partners.map(p => p.id), [partnerId], 'the partner now appears as a Through partner');
  });
});

// --- what the lender looks at ------------------------------------------------

test('every dashboard, worklist and report runs and agrees with the loans', async () => {
  await asLender(async () => {
    const loans = await loanListRows(today());
    assert.equal(loans.length, 3, 'Solo, Joint and Through');

    const business = await businessDashboard();
    // the late cheque was given a new date, so it is waiting on that date rather than chasing
    assert.equal(business.metrics.late.count, 0, 'a late cheque with a new date is not still "late, no new date"');
    assert.equal(business.today, today());

    const forecast = await collectionsForecast();
    assert.equal(forecast.days.length, 10, 'the forecast is always ten days');

    const personal = await personalDashboard(lender.userId);
    assert.equal(personal.accounts.length, 3);
    assert.equal(
      personal.totals.ownFace,
      2500000_00 + 600000_00 + 500000_00,
      "the owner's share spans all three loan types",
    );

    const outstanding = await outstandingReport(null, null, null);
    assert.deepEqual(outstanding.sections.map(s => s.key), ['solo', 'joint', partnerId],
      'Solo, Joint, then one section per Through partner');
    assert.ok(outstanding.share > 0, 'something is still owed to the owner');
    for (const section of outstanding.sections)
      assert.equal(section.share, section.received + section.owed,
        `${section.label}: my share must be what I have received plus what is still owed, to the paisa`);

    // each of these is a different query shape over the same loans
    for (const view of ['today', 'schedule', 'yesterday', 'older', 'followup', 'upcoming'])
      assert.ok(await chequeList(view), `cheque list: ${view}`);
    assert.ok(await collectionsDetail(today()));
    assert.ok(await expectedCollections(today(), day(6), null));
    assert.ok(await throughPendingInstallments(partnerId, today()));
    assert.ok(await businessAnalytics('current', today()));
    assert.ok(await personalAnalytics(lender.userId, 'current'));
    assert.ok(await borrowerProfile(borrowerId));
    assert.ok(await partyLoans(partnerId, today()));

    const activity = await activityFeed(today().slice(0, 7));
    assert.ok(activity.events.length > 0, 'the month has a trail of what happened');
  });
});

test('a loan completes on its own once nothing is left to collect', async () => {
  await asLender(async () => {
    const loan = await createAccount({
      type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: staffBorrowerId,
      face: '100000', rate: '10', agreementDate: day(-3), basis: 'FACE_SHARE', partners: [],
      schedule: { mode: 'COUNT', count: 2, firstDate: day(-1), intervalDays: 7 },
    }, lender.userId);

    const view = await accountView(loan.id);
    await confirmChequeResult(view.installments[0].cheque_id, 'PASSED', lender.userId, today());
    assert.equal((await accountView(loan.id)).account.status, 'ACTIVE', 'still owed half');

    await confirmChequeResult(view.installments[1].cheque_id, 'PASSED', lender.userId, today());
    assert.equal((await accountView(loan.id)).account.status, 'COMPLETED', 'now fully paid');

    // undoing the last cheque reopens it
    await resetChequeResult(view.installments[1].cheque_id, lender.userId);
    assert.equal((await accountView(loan.id)).account.status, 'ACTIVE', 'and it is owed again');
  });
});

test('a loan paid off early closes every open installment at once', async () => {
  await asLender(async () => {
    const loan = await createAccount({
      type: 'SOLO_SELF_MANAGED', arrangement: 'NONE', borrowerId: staffBorrowerId,
      face: '300000', rate: '12', agreementDate: day(-2), basis: 'FACE_SHARE', partners: [],
      schedule: { mode: 'COUNT', count: 6, firstDate: day(1), intervalDays: 7 },
    }, lender.userId);
    const closed = await closeLoan(loan.id, { receivedDate: today() }, lender.userId);
    assert.equal(closed.status, 'COMPLETED');
    assert.equal(closed.installments, 6);
    assert.equal(closed.amount_paise, 300000_00, 'the whole loan amount came in');
  });
});

test('a recorded payment and an edited loan both hold up', async () => {
  await asLender(async () => {
    await updateAccount(soloId, { notes: 'Collected at the shop', contactName: 'Kumar' }, lender.userId);
    const view = await accountView(soloId);
    assert.equal(view.account.notes, 'Collected at the shop');

    const receipt = await recordReceipt(
      { amount: '1000', method: 'CASH', installmentId: view.installments[5].id, receivedDate: today(), reference: 'part of 6' },
      soloId, lender.userId,
    );
    assert.ok(receipt.id);
    const after = await accountView(soloId);
    assert.equal(Number(after.installments[5].paid_paise), 1000_00);
  });
});

test('the business name and loan types are the lender\'s own settings', async () => {
  await asLender(async () => {
    assert.equal((await getBusinessSettings()).businessName, 'Ramesh Finance');
    await saveBusinessSettings({ businessName: 'Ramesh Finance & Co', loanTypes: { solo: true, joint: true, through: false } }, lender.userId);
    const saved = await getBusinessSettings();
    assert.equal(saved.businessName, 'Ramesh Finance & Co');
    assert.equal(saved.loanTypes.through, false);
    // switching a type off hides it from Add Loan only; the Through loan is still there
    assert.ok(await accountView(throughId), 'the existing Through loan keeps working');
  });
});

test('staff are invited to this lender, not to the product', async () => {
  await asLender(async () => {
    const invited = await inviteEmployee(lender.userId, 'clerk@example.com', ['cheques'], ['confirm_cheque_result']);
    assert.ok(invited.id);
    const team = await listEmployees(lender.userId);
    assert.deepEqual(team.map(t => t.email).sort(), ['clerk@example.com', team.find(t => t.isYou)!.email].sort());
    const clerk = team.find(t => t.email === 'clerk@example.com')!;
    assert.deepEqual(clerk.allowedPages, ['cheques']);
    assert.equal(clerk.role, 'EMPLOYEE');
  });
});
