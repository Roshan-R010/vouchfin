// Decides which financial terms an Edit Loan request really changes. The form sends every field back,
// so "sent" must never be read as "changed": each value is compared with what is stored.

export type StoredLoan = { face_paise: number | bigint; rate_text: string; commission_percent: string | null; agreement_date: string };
export type StoredContribution = { party_id: string; input_basis: string; entered_paise: number | bigint };
export type CashChoices = { ownerCashSource: string; partnerCustody: { partyId: string; custody: string }[] };
export type TermChanges = { face: boolean; rate: boolean; commission: boolean; contributors: boolean; cash: boolean; date: boolean };

const DEFAULT_CUSTODY = 'NEW_HELD'; // what the form shows when nothing is stored

/** Same percentage, whatever the spelling ("17", "17.0", " 17 "). Blank means none. */
export function samePercent(a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => { const s = String(v ?? '').trim(); return s === '' ? 0 : Number(s); };
  const x = norm(a), y = norm(b);
  return Number.isFinite(x) && Number.isFinite(y) && x === y;
}

/**
 * @param parseMoney rupee text → paise (throws on bad input; a bad value counts as a change so it is validated)
 */
export function loanTermChanges(data: any, loan: StoredLoan, oldContribs: StoredContribution[], ownerPartyId: string, prior: CashChoices, parseMoney: (v: unknown) => bigint): TermChanges {
  const paise = (v: unknown) => { try { return parseMoney(v); } catch { return null; } };
  const face = data.face !== undefined && paise(data.face) !== BigInt(loan.face_paise);
  const rate = data.rate !== undefined && !samePercent(data.rate, loan.rate_text);
  const commission = data.commissionPercent !== undefined && !samePercent(data.commissionPercent, loan.commission_percent);
  const date = data.agreementDate !== undefined && data.agreementDate !== '' && data.agreementDate !== loan.agreement_date;

  let contributors = false;
  if (data.partners !== undefined) {
    const partnersOld = oldContribs.filter(c => c.party_id !== ownerPartyId);
    const storedBasis = (partnersOld[0] || oldContribs[0])?.input_basis || 'FACE_SHARE';
    const key = (rows: { id: string; amount: bigint | null }[]) => rows.map(r => `${r.id}:${r.amount}`).sort().join('|');
    const sent = Array.isArray(data.partners) ? data.partners.map((p: any) => ({ id: String(p?.partyId ?? ''), amount: paise(p?.amount) })) : [];
    const basisChanged = (data.basis === 'NET_CASH' || data.basis === 'FACE_SHARE') && data.basis !== storedBasis;
    contributors = !Array.isArray(data.partners) || sent.some((r: { amount: bigint | null }) => r.amount === null) || basisChanged
      || key(sent) !== key(partnersOld.map(c => ({ id: c.party_id, amount: BigInt(c.entered_paise) })));
  }

  const custodyOf = (id: string) => prior.partnerCustody.find(c => c.partyId === id)?.custody || DEFAULT_CUSTODY;
  const cash = (data.ownerCashSource !== undefined && data.ownerCashSource !== prior.ownerCashSource)
    || (Array.isArray(data.partnerCustody) && data.partnerCustody.some((c: any) => c?.custody !== custodyOf(String(c?.partyId ?? ''))));

  return { face, rate, commission, contributors, cash, date };
}

/** A receipt counts as paid only while it has not been reversed. */
export function hasActivePayments(receipts: { id: string; reversal_of: string | null }[]): boolean {
  const reversed = new Set(receipts.filter(r => r.reversal_of).map(r => r.reversal_of));
  return receipts.some(r => !r.reversal_of && !reversed.has(r.id));
}
