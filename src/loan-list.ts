import { db, all } from './prisma-db.ts';
import { lateOutcome } from './domain/late-cheques.ts';

const PAID = `COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.installment_id=i.id),0)`;
const CANCELLED = `EXISTS(SELECT 1 FROM installment_decisions d WHERE d.installment_id=i.id AND d.decision='CANCELLED')`;
// every loan a borrower or partner is connected to, including a company's linked people
const PARTY_SCOPE = `(a.borrower_id=? OR a.manager_id=? OR EXISTS(SELECT 1 FROM contributions c WHERE c.account_id=a.id AND c.party_id=?) OR EXISTS(SELECT 1 FROM parties member WHERE member.id=a.borrower_id AND member.organization_id=?))`;

/** Rows shown on All Loans and on a borrower / partner page. */
export async function loanListRows(today: string, partyId?: string) {
  const scope = partyId ? [partyId, partyId, partyId, partyId] : [];
  // this party's own cash and interest share on each loan
  const share = (column: string) => `(SELECT COALESCE(SUM(c.${column}),0)::bigint FROM contributions c WHERE c.account_id=a.id AND c.party_id=?)`;
  const shares = partyId ? `${share('net_paise')} party_net_paise,${share('profit_paise')} party_profit_paise,` : '';
  return all(db, `SELECT a.id,a.reference,a.type,a.arrangement,a.face_paise,a.interest_paise,a.net_paise,a.commission_percent,a.commission_paise,a.mediator_name,a.funded_date,a.status,a.agreement_date,a.rate_text,a.notes,a.borrower_id,a.manager_id,a.contact_name,
    CASE WHEN b.kind = 'PERSON' THEN b.name ELSE '' END AS borrower_person_name,
    CASE WHEN b.kind = 'ORGANIZATION' THEN b.name ELSE o.name END AS organization_name,
    COALESCE(o.name,b.name) borrower_name,
    m.name manager_name,
    ${shares}
    (SELECT STRING_AGG(c.party_id::text,',') FROM contributions c WHERE c.account_id=a.id) partner_ids,
    COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.account_id=a.id),0) collected_paise,
    (SELECT COUNT(*) FROM receipts r WHERE r.account_id=a.id AND r.reversal_of IS NULL) receipt_count,
    schedule.next_due_date,schedule.installments_left,schedule.missed_count
    FROM accounts a
    LEFT JOIN parties b ON b.id=a.borrower_id
    LEFT JOIN parties o ON o.id=b.organization_id
    LEFT JOIN parties m ON m.id=a.manager_id
    LEFT JOIN LATERAL (
      SELECT MIN(due_date) FILTER (WHERE paid_paise<amount_paise) next_due_date,
        COUNT(*) FILTER (WHERE paid_paise<amount_paise) installments_left,
        COUNT(*) FILTER (WHERE paid_paise<amount_paise AND due_date<? AND NOT cancelled) missed_count
      FROM (
        SELECT i.due_date,i.amount_paise,${PAID} paid_paise,${CANCELLED} cancelled
        FROM installments i WHERE i.account_id=a.id
      ) scheduled
    ) schedule ON true
    ${partyId ? `WHERE ${PARTY_SCOPE}` : ''}
    ORDER BY a.created_at DESC`, ...(partyId ? [partyId, partyId] : []), today, ...scope);
}

export async function partyLoans(partyId: string, today: string) {
  const loans = await loanListRows(today, partyId);
  const late = await all(db, `SELECT a.id account_id,a.reference,i.due_date,i.amount_paise-${PAID} due_paise,EXISTS(SELECT 1 FROM cheques ch WHERE ch.installment_id=i.id AND ch.late_marked_on IS NOT NULL) late_cheque
    FROM installments i
    JOIN accounts a ON a.id=i.account_id
    WHERE ${PARTY_SCOPE} AND i.due_date<? AND ${PAID}<i.amount_paise AND NOT ${CANCELLED}
      AND a.status<>'COMPLETED'
      AND NOT (a.face_paise>0 AND a.face_paise<=COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.account_id=a.id),0))
    ORDER BY i.due_date,a.reference`, partyId, partyId, partyId, partyId, today);
  const lateCheques = await lateChequeHistory(PARTY_SCOPE, [partyId, partyId, partyId, partyId]);
  return { loans, late, lateCheques };
}

/** Every cheque ever marked Late in `scope` (SQL over alias `a` = accounts), newest first: loan, cheque date,
 *  day marked, the new date (follow-up cheque) and how it turned out. Self-managed loans only (Through has no cheques). */
export async function lateChequeHistory(scope: string, params: unknown[]) {
  const rows = await all(db, `SELECT a.id account_id,a.reference,c.id cheque_id,c.scheduled_date cheque_date,c.late_marked_on,c.amount_paise,
      nx.scheduled_date new_date,i.amount_paise installment_amount,${PAID} paid_paise
    FROM cheques c JOIN accounts a ON a.id=c.account_id JOIN installments i ON i.id=c.installment_id
    LEFT JOIN cheques nx ON nx.replaces_cheque_id=c.id
    WHERE c.late_marked_on IS NOT NULL AND ${scope}
    ORDER BY c.late_marked_on DESC,c.scheduled_date DESC`, ...params);
  return rows.map(({ installment_amount, paid_paise, ...row }) => ({ ...row, outcome: lateOutcome({ paid_paise, installment_amount, new_date: row.new_date }) }));
}
