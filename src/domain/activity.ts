// Turns audit_events rows (already joined to loans and parties) into readable activity entries.

export type ActivityEvent = {
  at: string; title: string; who: string; reference: string; accountId: string | null; amountPaise: number | null;
  isMoney: boolean; isLoanAdded: boolean; undone: boolean; deleted: boolean; receivedOn: string | null; note: string; by: string;
};

const TITLES: Record<string, string> = {
  'account.created': 'Loan added', 'account.updated': 'Loan edited', 'account.deleted': 'Loan deleted',
  'account.funded': 'Loan funding confirmed', 'account.status_changed': 'Loan status changed', 'account.closed_early': 'Loan closed (paid early)',
  'party.created': 'Borrower or partner added', 'party.updated': 'Borrower or partner edited', 'party.deleted': 'Borrower or partner deleted',
  'receipt.recorded': 'Payment received', 'receipt.reversed': 'Payment reversed',
  'cheque.passed_confirmed': 'Cheque passed', 'cheque.late_marked': 'Cheque late', 'cheque.bounced_confirmed': 'Cheque late', 'cheque.result_undone': 'Cheque result undone',
  'cheque.redeposit_added': 'Late cheque given a new date', 'cheque.redeposit_removed': 'New date removed', 'cheque.redeposit_date_changed': 'New date moved',
  'installment.date_changed': 'Installment date moved', 'installment.cancelled': 'Installment cancelled', 'installment.cancel_undone': 'Installment cancel undone',
  'installment.part_payments_saved': 'Part payments updated',
  'document.created': 'Document uploaded', 'document.deleted': 'Document deleted',
  'bounce_reminder.collected': 'Bounced cheque marked collected', 'bounce_reminder.seen': 'Bounce reminder seen', 'distribution.recorded': 'Partner payout',
  'user.created': 'Account set up', 'user.invited': 'Employee added', 'user.role_changed': 'Role changed',
  'user.permissions_updated': 'Permissions changed', 'business_settings.updated': 'Business settings changed', 'user.revoked': 'Access revoked', 'user.restored': 'Access restored',
};

const istDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));

const emailIn = (detail: string) => { try { return String(JSON.parse(detail).email || ''); } catch { return ''; } };

// Once a loan is deleted its receipt and cheque rows are gone, so the passed cheque's own receipt event can
// only be recognised by being written by the same user, for the same amount, moments earlier.
function deletedChequeReceipts(rows: any[]) {
  const paise = (r: any) => String(r.detail || '').match(/(\d+) paise/)?.[1];
  const matched = new Set<any>();
  for (const cheque of rows.filter(r => r.entity === 'cheque' && r.action === 'passed_confirmed' && !r.found)) {
    const receipt = rows.find(r => r.entity === 'receipt' && r.action === 'recorded' && !r.found && !matched.has(r)
      && r.username === cheque.username && paise(r) === paise(cheque)
      && Math.abs(Date.parse(cheque.created_at) - Date.parse(r.created_at)) <= 10_000);
    if (receipt) matched.add(receipt);
  }
  return matched;
}

export function activityEvents(rows: any[]): ActivityEvent[] {
  const duplicates = deletedChequeReceipts(rows);
  return rows
    // a passed cheque writes both a receipt and a cheque event; contacts_updated always accompanies a party event
    .filter(r => !(r.entity === 'receipt' && r.action === 'recorded' && r.from_cheque) && !duplicates.has(r) && r.action !== 'contacts_updated')
    .map(r => {
      const key = `${r.entity}.${r.action}`, detail = String(r.detail || '');
      const logged = detail.match(/(\d+) paise/)?.[1];
      const amount = key === 'account.created' ? r.face_paise : r.receipt_paise ?? (logged ? Number(logged) : r.other_paise);
      const isMoney = key === 'receipt.recorded' || key === 'cheque.passed_confirmed';
      let note = '';
      if (key === 'receipt.reversed') note = detail;
      else if (key === 'account.status_changed') note = detail.toLowerCase();
      else if (key === 'account.closed_early') note = detail.replace(/; \d+ paise/, '');
      else if (key === 'installment.date_changed' || key === 'installment.part_payments_saved' || key === 'cheque.redeposit_date_changed') note = detail;
      else if (key === 'cheque.redeposit_added') note = detail.replace(/; amount \d+ paise$/, '');
      else if (key === 'cheque.late_marked') note = detail.replace(/; amount \d+ paise$/, '').replace(/^(\S+) -> (no date yet|\S+)$/, (_, due, next) => `Due ${due}, ${next === 'no date yet' ? next : 'new date ' + next}`);
      else if (r.entity === 'user') note = emailIn(detail);
      const loanEvent = !['party', 'user'].includes(r.entity);
      return {
        at: r.created_at,
        title: TITLES[key] || `${r.entity} ${r.action}`.replace(/_/g, ' '),
        who: r.who || r.party_name || (r.entity === 'party' && r.action !== 'contacts_updated' ? detail : ''),
        reference: r.reference || (r.entity === 'account' ? detail.match(/LN[A-Z0-9-]+/)?.[0] || '' : ''),
        accountId: r.account_id || null,
        amountPaise: amount ?? null,
        isMoney,
        isLoanAdded: key === 'account.created',
        undone: isMoney && !!r.undone,
        deleted: loanEvent && r.action !== 'deleted' && TITLES[key] !== undefined && !r.found,
        receivedOn: key === 'receipt.recorded' && r.received_date && r.received_date !== istDay(r.created_at) ? r.received_date : null,
        note,
        by: r.username || '',
      };
    });
}

/** UTC ISO bounds [from, to) of a YYYY-MM month in India time. */
export function monthBounds(month: string): [string, string] {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!match) throw Object.assign(new Error('Choose a month.'), { status: 400 });
  const year = Number(match[1]), mm = Number(match[2]);
  const next = mm === 12 ? `${year + 1}-01` : `${year}-${String(mm + 1).padStart(2, '0')}`;
  const start = (m: string) => new Date(`${m}-01T00:00:00+05:30`).toISOString();
  return [start(month), start(next)];
}
