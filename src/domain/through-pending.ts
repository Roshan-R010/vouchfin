// Pending tab (Through installments past due and unpaid): grouping by party. Pure, no I/O.
export type PendingRow = { account_id: string; reference: string; due_date: string; amount_paise: number; paid_paise: number; sequence_no: number; installment_count: number };
export type PendingParty = { name: string; rows: PendingRow[]; count: number; amount: number };

/** Rows (already sorted by party then date) → one group per party, in that order. Pure. */
export function groupPending(rows: (PendingRow & { party_name: string })[]): PendingParty[] {
  const parties = new Map<string, PendingParty>();
  for (const { party_name, ...row } of rows) {
    const name = party_name || 'Borrower';
    if (!parties.has(name)) parties.set(name, { name, rows: [], count: 0, amount: 0 });
    const party = parties.get(name)!;
    party.rows.push(row); party.count++; party.amount += row.amount_paise;
  }
  return [...parties.values()];
}
