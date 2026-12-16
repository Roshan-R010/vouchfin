// Late cheques: small rules shared by the service, the Cheque Schedule PDF and the borrower page (no I/O).

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const dayMonth = (value: string) => { const [, month, day] = value.split('-'); return `${Number(day)} ${MONTHS[Number(month) - 1]}`; };

/** A late cheque's new date must come after the late cheque's own date. */
export function checkLateDate(chequeDate: string, newDate: string): void {
  if (newDate <= chequeDate) throw Object.assign(new Error('The new date must be after the late cheque date.'), { status: 400 });
}

/** Count and total of a cheque list; Late cheques are listed but never counted (they moved to a new date). */
export function countedCheques<T extends { status: string; amount_paise: number }>(rows: T[]): { count: number; amount: number } {
  const counted = rows.filter(row => row.status !== 'LATE');
  return { count: counted.length, amount: counted.reduce((total, row) => total + Number(row.amount_paise), 0) };
}

/** "Late → 5 DEC" or "Late · no date yet"; `ascii` for the PDF (Helvetica has no arrow or middle dot). */
export function lateLabel(newDate: string | null | undefined, ascii = false): string {
  if (newDate) return `Late ${ascii ? '->' : '→'} ${dayMonth(newDate)}`;
  return `Late ${ascii ? '-' : '·'} no date yet`;
}

/** How a late cheque turned out: its installment paid, still waiting on the new date, or no new date yet. */
export function lateOutcome(row: { paid_paise: number; installment_amount: number; new_date: string | null }): 'PAID' | 'PENDING' | 'NO_DATE' {
  if (Number(row.paid_paise) >= Number(row.installment_amount)) return 'PAID';
  return row.new_date ? 'PENDING' : 'NO_DATE';
}
