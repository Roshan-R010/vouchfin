import { db, all } from './prisma-db.ts';
import { activityEvents, monthBounds } from './domain/activity.ts';

export async function activityFeed(month: string) {
  const [from, to] = monthBounds(month);
  const rows = await all(db, `SELECT e.entity,e.action,e.detail,e.created_at,u.username,
      a.id account_id,a.reference,a.face_paise,COALESCE(payee.name,o.name,b.name,m.name) who,COALESCE(p.name,tu.username) party_name,
      r.amount_paise receipt_paise,r.received_date,COALESCE(br.amount_paise,ds.amount_paise) other_paise,
      (CASE e.entity
        WHEN 'account' THEN a.id IS NOT NULL
        WHEN 'receipt' THEN r.id IS NOT NULL
        WHEN 'cheque' THEN c.id IS NOT NULL
        WHEN 'installment' THEN i.id IS NOT NULL
        WHEN 'document' THEN d.id IS NOT NULL
        WHEN 'bounce_reminder' THEN br.id IS NOT NULL
        WHEN 'distribution' THEN ds.id IS NOT NULL
        ELSE true END) found,
      -- the cheque link is cleared on undo, so the undo's reversal row identifies it afterwards
      (r.id IS NOT NULL AND (EXISTS(SELECT 1 FROM cheques x WHERE x.receipt_id=r.id)
        OR EXISTS(SELECT 1 FROM receipts x WHERE x.reversal_of=r.id AND x.external_ref='Cheque result undone'))) from_cheque,
      CASE e.entity
        WHEN 'receipt' THEN EXISTS(SELECT 1 FROM receipts x WHERE x.reversal_of=r.id)
        WHEN 'cheque' THEN EXISTS(SELECT 1 FROM audit_events x WHERE x.entity='cheque' AND x.entity_id=e.entity_id AND x.action='result_undone' AND x.created_at>=e.created_at
          AND x.detail LIKE (CASE e.action WHEN 'passed_confirmed' THEN 'Was PASSED%' WHEN 'bounced_confirmed' THEN 'Was BOUNCED%' ELSE '%' END))
        ELSE false END undone
    FROM audit_events e
    JOIN users u ON u.id=e.actor_id
    LEFT JOIN receipts r ON e.entity='receipt' AND r.id=e.entity_id
    LEFT JOIN cheques c ON e.entity='cheque' AND c.id=e.entity_id
    LEFT JOIN installments i ON e.entity='installment' AND i.id=e.entity_id
    LEFT JOIN loan_documents d ON e.entity='document' AND d.id=e.entity_id
    LEFT JOIN bounce_reminders br ON e.entity='bounce_reminder' AND br.id=e.entity_id
    LEFT JOIN distributions ds ON e.entity='distribution' AND ds.id=e.entity_id
    LEFT JOIN contributions dc ON dc.id=ds.contribution_id
    LEFT JOIN parties payee ON payee.id=dc.party_id
    LEFT JOIN accounts a ON a.id=COALESCE(CASE WHEN e.entity='account' THEN e.entity_id END,r.account_id,c.account_id,i.account_id,d.account_id,br.account_id,ds.account_id)
    LEFT JOIN parties b ON b.id=a.borrower_id
    LEFT JOIN parties o ON o.id=b.organization_id
    LEFT JOIN parties m ON m.id=a.manager_id
    LEFT JOIN parties p ON e.entity='party' AND p.id=e.entity_id
    LEFT JOIN users tu ON e.entity='user' AND tu.id=e.entity_id
    WHERE e.created_at>=? AND e.created_at<?
    ORDER BY e.created_at DESC`, from, to);
  return { month, events: activityEvents(rows) };
}
