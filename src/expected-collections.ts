import { db, all } from './prisma-db.ts';
import { today, shiftDate, date, fail } from './service.prisma.ts';
import { externalManagerRules } from './external-managers.ts';
import { parseCollectionSections, filterCollectionSections } from './domain/collections-filter.ts';

const PAID = `COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.installment_id=i.id),0)`;
const CANCELLED = `EXISTS(SELECT 1 FROM installment_decisions d WHERE d.installment_id=i.id AND d.decision='CANCELLED')`;
const BORROWER = `CASE WHEN p.kind='PERSON' THEN p.name ELSE '' END AS borrower_person_name,
      CASE WHEN p.kind='ORGANIZATION' THEN p.name ELSE org.name END AS organization_name,
      COALESCE(org.name,p.name) borrower_name,
      COALESCE(NULLIF(org.phone,''),NULLIF(p.phone,''),'') borrower_phone,
      i.sequence_no,(SELECT COUNT(*) FROM installments x WHERE x.account_id=a.id) installment_count,
      a.id account_id,a.reference`;

export type ExpectedRow = {
  account_id: string; reference: string; due_date: string; amount_paise: number;
  sequence_no: number; installment_count: number;
  borrower_name?: string | null; borrower_person_name?: string | null; organization_name?: string | null; borrower_phone?: string | null;
};
export type ExpectedSection = { key: 'self' | 'ganesh' | 'trueFinance'; label: string; rows: ExpectedRow[]; count: number; amount: number };
export type ExpectedReport = { date: string; endDate: string; sections: ExpectedSection[]; count: number; amount: number };

const section = (key: ExpectedSection['key'], label: string, rows: ExpectedRow[]): ExpectedSection =>
  ({ key, label, rows, count: rows.length, amount: rows.reduce((total, row) => total + row.amount_paise, 0) });

/** Everything due to come in between two dates: Solo/Joint cheques, then Through loans per manager. Full amounts. */
export async function expectedCollections(from?: string, to?: string, only?: string | null): Promise<ExpectedReport> {
  const start = date(from || today());
  const end = date(to || shiftDate(start, 6));
  if (end < start) fail('End date must be on or after start date.');

  // same rule as the deposit worklist: pending cheque, installment not fully paid, active Solo/Joint loan
  const self = await all(db, `SELECT * FROM (
    SELECT c.scheduled_date due_date,c.amount_paise,c.status,i.amount_paise installment_amount,${PAID} paid_paise,${BORROWER}
    FROM cheques c JOIN installments i ON i.id=c.installment_id JOIN accounts a ON a.id=c.account_id
    LEFT JOIN parties p ON p.id=a.borrower_id LEFT JOIN parties org ON org.id=p.organization_id
    WHERE a.type IN ('SOLO_SELF_MANAGED','JOINT_SELF_MANAGED') AND a.status='ACTIVE' AND c.scheduled_date>=? AND c.scheduled_date<=?
  ) t WHERE status='PENDING' AND paid_paise<installment_amount ORDER BY due_date,borrower_name,sequence_no`, start, end);

  // Through loans have no cheques: an installment is expected until it is fully paid or marked Cancelled
  const through = await all(db, `SELECT * FROM (
    SELECT i.due_date,i.amount_paise-${PAID} amount_paise,a.manager_id,${BORROWER}
    FROM installments i JOIN accounts a ON a.id=i.account_id
    LEFT JOIN parties p ON p.id=a.borrower_id LEFT JOIN parties org ON org.id=p.organization_id
    WHERE a.type='EXTERNAL' AND a.status='ACTIVE' AND i.due_date>=? AND i.due_date<=? AND NOT ${CANCELLED}
  ) t WHERE amount_paise>0 ORDER BY due_date,borrower_name,sequence_no`, start, end);

  const [ganesh, trueFinance] = externalManagerRules();
  const names = new Map((await all(db, 'SELECT id,name FROM parties WHERE id IN (?,?)', ganesh.id, trueFinance.id)).map(p => [p.id, p.name]));
  const sections = [
    section('self', 'Solo / Joint', self),
    section('ganesh', names.get(ganesh.id) || 'Ganesh', through.filter(row => row.manager_id === ganesh.id)),
    section('trueFinance', names.get(trueFinance.id) || 'True Finance', through.filter(row => row.manager_id === trueFinance.id))
  ];
  return filterCollectionSections({ date: start, endDate: end, sections, count: 0, amount: 0 }, parseCollectionSections(only));
}
