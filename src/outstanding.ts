import { all, db } from './prisma-db.ts';
import { getOwnerPartyId } from './owner-party.ts';
import { externalManagerRules } from './external-managers.ts';
import { buildOutstanding, parseMonthRange, parseOutstandingSections, type OutstandingLoan, type OutstandingReport } from './domain/outstanding.ts';

/** Personal "Outstanding Amount": Ayyappan's share of what borrowers still owe, by loan type. */
export async function outstandingReport(only?: string | null, from?: string | null, to?: string | null): Promise<OutstandingReport> {
  const keys = parseOutstandingSections(only);
  let range;
  try { range = parseMonthRange(from, to); } catch (e: any) { const err: any = new Error(e.message); err.status = 400; throw err; }
  const ownerPartyId = await getOwnerPartyId();
  const [ganesh, trueFinance] = externalManagerRules().map(rule => rule.id);
  const loans = await all(db, `SELECT a.id,a.reference,a.type,a.status,a.agreement_date,a.face_paise,a.manager_id,m.name manager_name,COALESCE(b.organization_id,a.borrower_id) borrower_id,
      COALESCE(o.name,b.name) borrower_name,
      COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.account_id=a.id),0) collected_paise,
      COALESCE((SELECT SUM(i.amount_paise) FROM installments i JOIN installment_decisions d ON d.installment_id=i.id AND d.decision='CANCELLED' WHERE i.account_id=a.id),0) cancelled_paise,
      (SELECT COUNT(*) FROM receipts r WHERE r.account_id=a.id) receipt_count
    FROM accounts a JOIN contributions own ON own.account_id=a.id AND own.party_id=?
    LEFT JOIN parties b ON b.id=a.borrower_id LEFT JOIN parties o ON o.id=b.organization_id LEFT JOIN parties m ON m.id=a.manager_id
    WHERE a.status IN ('ACTIVE','DEFAULTED','STOPPED_PAYING') ${range ? 'AND a.agreement_date>=? AND a.agreement_date<=?' : ''}
    ORDER BY a.agreement_date`, ownerPartyId, ...(range ? [range.start, range.end] : [])) as OutstandingLoan[];
  if (loans.length) {
    const contributions = await all(db, `SELECT account_id,id,party_id,face_paise FROM contributions WHERE account_id IN (${loans.map(() => '?').join(',')})`, ...loans.map(l => l.id));
    for (const loan of loans) loan.contributions = contributions.filter((c: any) => c.account_id === loan.id);
  }
  return buildOutstanding(loans, ownerPartyId, { ganesh, trueFinance }, keys, range);
}
