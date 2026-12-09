// "Outstanding Amount": what borrowers still owe Ayyappan, his share only. Pure, no I/O.
import { allocate } from './money.ts';

export const OUTSTANDING_SECTIONS = ['solo', 'joint', 'ganesh', 'trueFinance'] as const;
export type OutstandingSectionKey = typeof OUTSTANDING_SECTIONS[number];
export const OUTSTANDING_LABELS: Record<OutstandingSectionKey, string> = {
  solo: 'Solo', joint: 'Joint', ganesh: 'Through · Ganesh', trueFinance: 'Through · True Finance',
};

/** `only` query value → chosen sections in page order. Empty or nothing recognised means all. */
export function parseOutstandingSections(only: string | null | undefined): OutstandingSectionKey[] {
  const asked = new Set(String(only || '').split(','));
  const chosen = OUTSTANDING_SECTIONS.filter(key => asked.has(key));
  return chosen.length ? chosen : [...OUTSTANDING_SECTIONS];
}

export type MonthRange = { from: string; to: string; start: string; end: string } | null;
/** `from`/`to` as YYYY-MM (loans started in these months, inclusive). Both missing → all loans. */
export function parseMonthRange(from: string | null | undefined, to: string | null | undefined): MonthRange {
  const month = /^\d{4}-(0[1-9]|1[0-2])$/;
  const f = String(from || '').trim(), t = String(to || '').trim();
  if (!f && !t) return null;
  const a = f || t, b = t || f;
  if (!month.test(a) || !month.test(b)) throw new Error('Choose months as YYYY-MM.');
  const [lo, hi] = a <= b ? [a, b] : [b, a];
  const [y, m] = hi.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: lo, to: hi, start: `${lo}-01`, end: `${hi}-${String(lastDay).padStart(2, '0')}` };
}

export type OutstandingLoan = {
  id: string; reference: string; type: string; status: string; agreement_date: string;
  face_paise: number | bigint; collected_paise: number | bigint; cancelled_paise: number | bigint; receipt_count: number | bigint;
  manager_id: string | null; manager_name?: string | null; borrower_id?: string | null; borrower_name?: string | null;
  contributions: { id: string; party_id: string; face_paise: number | bigint }[];
};
export type OwnShare = { loanDue: number; loanOwed: number; ownShare: number; ownReceived: number; ownOwed: number };

/**
 * Ayyappan's piece of one loan. Due = loan amount − cancelled installments; it and the money received are split
 * by loan share (largest remainder, as everywhere else), so share = received + owed to the paisa.
 */
export function ownShareOf(loan: OutstandingLoan, ownerPartyId: string): OwnShare | null {
  const own = loan.contributions.find(c => c.party_id === ownerPartyId);
  if (!own) return null;
  const weights = loan.contributions.map(c => ({ id: c.id, weight: BigInt(c.face_paise) }));
  const big = (v: number | bigint) => BigInt(v);
  const due = big(loan.face_paise) - big(loan.cancelled_paise);
  const dueSafe = due > 0n ? due : 0n;
  const collected = big(loan.collected_paise) > 0n ? big(loan.collected_paise) : 0n;
  const received = collected < dueSafe ? collected : dueSafe;
  const piece = (total: bigint) => allocate(total, weights).find(a => a.id === own.id)!.amount;
  const ownShare = piece(dueSafe), ownReceived = piece(received);
  return {
    loanDue: Number(dueSafe), loanOwed: Number(dueSafe - received),
    ownShare: Number(ownShare), ownReceived: Number(ownReceived), ownOwed: Number(ownShare - ownReceived),
  };
}

export function sectionOf(loan: { type: string; manager_id: string | null }, ganeshId: string, trueFinanceId: string): OutstandingSectionKey | null {
  if (loan.type === 'SOLO_SELF_MANAGED') return 'solo';
  if (loan.type === 'JOINT_SELF_MANAGED') return 'joint';
  if (loan.type === 'EXTERNAL' && loan.manager_id === ganeshId) return 'ganesh';
  if (loan.type === 'EXTERNAL' && loan.manager_id === trueFinanceId) return 'trueFinance';
  return null;
}

export type OutstandingRow = Omit<OutstandingLoan, 'contributions'> & OwnShare & { section: OutstandingSectionKey; untracked: boolean };
/** One line per borrower in a section (Detailed view): their loans' outstanding added together. `owed` is Ayyappan's share,
 * `loanOwed` what the whole loan still owes (True Finance shows both: the rest is the partner's share). */
export type OutstandingParty = { key: string; name: string; loans: number; owed: number; loanOwed: number; defaulted: boolean; untracked: boolean };
export type OutstandingSection = { key: OutstandingSectionKey; label: string; rows: OutstandingRow[]; parties: OutstandingParty[]; count: number; owed: number; loanOwed: number; share: number; received: number };
export type OutstandingReport = { sections: OutstandingSection[]; count: number; owed: number; share: number; received: number; only: OutstandingSectionKey[]; range: MonthRange };

/** Group loans that still owe Ayyappan something, by section; totals per section and overall. Largest owed first. */
export function buildOutstanding(loans: OutstandingLoan[], ownerPartyId: string, ids: { ganesh: string; trueFinance: string }, only: OutstandingSectionKey[], range: MonthRange): OutstandingReport {
  const rows: OutstandingRow[] = [];
  for (const loan of loans) {
    if (!['ACTIVE', 'DEFAULTED', 'STOPPED_PAYING'].includes(loan.status)) continue;
    if (range && (loan.agreement_date < range.start || loan.agreement_date > range.end)) continue;
    const section = sectionOf(loan, ids.ganesh, ids.trueFinance);
    if (!section || !only.includes(section)) continue;
    const share = ownShareOf(loan, ownerPartyId);
    if (!share || share.ownOwed <= 0) continue;
    const { contributions: _c, ...rest } = loan;
    rows.push({ ...rest, ...share, section, untracked: loan.type === 'EXTERNAL' && Number(loan.receipt_count) === 0 });
  }
  const sum = (list: OutstandingRow[], key: 'ownOwed' | 'ownShare' | 'ownReceived' | 'loanOwed') => list.reduce((n, r) => n + r[key], 0);
  const sections = only.map(key => {
    const list = rows.filter(r => r.section === key).sort((a, b) => b.ownOwed - a.ownOwed || a.reference.localeCompare(b.reference));
    const parties = new Map<string, OutstandingParty>();
    for (const r of list) {
      const id = r.borrower_id || r.id, p = parties.get(id) || { key: id, name: r.borrower_name || r.manager_name || r.reference, loans: 0, owed: 0, loanOwed: 0, defaulted: false, untracked: false };
      p.loans++; p.owed += r.ownOwed; p.loanOwed += r.loanOwed; p.defaulted ||= r.status !== 'ACTIVE'; p.untracked ||= r.untracked;
      parties.set(id, p);
    }
    const byParty = [...parties.values()].sort((a, b) => b.owed - a.owed || a.name.localeCompare(b.name));
    return { key, label: OUTSTANDING_LABELS[key], rows: list, parties: byParty, count: list.length, owed: sum(list, 'ownOwed'), loanOwed: sum(list, 'loanOwed'), share: sum(list, 'ownShare'), received: sum(list, 'ownReceived') };
  });
  return {
    sections, count: rows.length, owed: sum(rows, 'ownOwed'), share: sum(rows, 'ownShare'), received: sum(rows, 'ownReceived'),
    only, range,
  };
}
