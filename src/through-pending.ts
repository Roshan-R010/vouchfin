import { db, all } from './prisma-db.ts';
import { today } from './service.prisma.ts';
import { externalManagerRules } from './external-managers.ts';
import { groupPending, type PendingParty } from './domain/through-pending.ts';
export type { PendingRow, PendingParty } from './domain/through-pending.ts';

/**
 * Pending installments of Through loans for one manager, grouped by party.
 * Pending = the same rule as the amber "Pending" pill on the loan page: due before today,
 * not fully paid, not Cancelled. same loan statuses as Outstanding (Active, Defaulted, Stopped paying). Remaining amounts.
 */
export type PendingReport = { manager: 'ganesh' | 'trueFinance'; managerName: string; asOf: string; parties: PendingParty[]; count: number; amount: number };

const PAID = `COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.installment_id=i.id),0)`;
const CANCELLED = `EXISTS(SELECT 1 FROM installment_decisions d WHERE d.installment_id=i.id AND d.decision='CANCELLED')`;

export async function throughPendingInstallments(manager?: string | null, asOf = today()): Promise<PendingReport> {
  const key = manager === 'ganesh' ? 'ganesh' : 'trueFinance';
  const [ganesh, trueFinance] = externalManagerRules();
  const managerId = key === 'ganesh' ? ganesh.id : trueFinance.id;
  const rows = await all(db, `SELECT * FROM (
    SELECT a.id account_id,a.reference,i.due_date,i.sequence_no,i.amount_paise-${PAID} amount_paise,${PAID} paid_paise,
      (SELECT COUNT(*) FROM installments x WHERE x.account_id=a.id) installment_count,
      COALESCE(org.name,p.name,a.contact_name,'') party_name
    FROM installments i JOIN accounts a ON a.id=i.account_id
    LEFT JOIN parties p ON p.id=a.borrower_id LEFT JOIN parties org ON org.id=p.organization_id
    WHERE a.type='EXTERNAL' AND a.manager_id=? AND a.status IN ('ACTIVE','DEFAULTED','STOPPED_PAYING') AND i.due_date<? AND NOT ${CANCELLED}
  ) t WHERE amount_paise>0 ORDER BY LOWER(party_name),due_date,reference,sequence_no`, managerId, asOf);
  const named = await all(db, 'SELECT name FROM parties WHERE id=?', managerId);
  const parties = groupPending(rows.map((r: any) => ({ ...r, amount_paise: Number(r.amount_paise), paid_paise: Number(r.paid_paise), sequence_no: Number(r.sequence_no), installment_count: Number(r.installment_count) })));
  return {
    manager: key, managerName: named[0]?.name || (key === 'ganesh' ? 'Ganesh' : 'True Finance'), asOf, parties,
    count: parties.reduce((n, p) => n + p.count, 0), amount: parties.reduce((n, p) => n + p.amount, 0)
  };
}
