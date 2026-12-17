// "Outstanding Amount": what borrowers still owe you, your share only. Pure, no I/O.
import { allocate } from './money.ts';

/** Section keys: 'solo', 'joint', or a Through partner's party id (one section per partner a loan goes through). */
export type OutstandingSectionKey = string;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `only` query value → the keys asked for. Unknown keys are dropped; an empty result means all sections. */
export function parseOutstandingSections(only: string | null | undefined): OutstandingSectionKey[] {
  return [...new Set(String(only || '').split(',').map(key => key.trim()).filter(key => key === 'solo' || key === 'joint' || UUID.test(key)))];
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
  through_partner_id: string | null; manager_name?: string | null; borrower_id?: string | null; borrower_name?: string | null;
  contributions: { id: string; party_id: string; face_paise: number | bigint }[];
};
export type OwnShare = { loanDue: number; loanOwed: number; ownShare: number; ownReceived: number; ownOwed: number };

/**
 * Your piece of one loan. Due = loan amount − cancelled installments; it and the money received are split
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

export function sectionOf(loan: { type: string; through_partner_id: string | null }): OutstandingSectionKey | null {
  if (loan.type === 'SOLO_SELF_MANAGED') return 'solo';
  if (loan.type === 'JOINT_SELF_MANAGED') return 'joint';
  if (loan.type === 'EXTERNAL') return loan.through_partner_id || null;
  return null;
}

export type OutstandingRow = Omit<OutstandingLoan, 'contributions'> & OwnShare & { section: OutstandingSectionKey; untracked: boolean };
/** One line per borrower in a section (Detailed view): their loans' outstanding added together. `owed` is your share,
 * `loanOwed` what the whole loan still owes (Through sections show both: the rest is the partners' share). */
export type OutstandingParty = { key: string; name: string; loans: number; owed: number; loanOwed: number; defaulted: boolean; untracked: boolean };
export type OutstandingSection = { key: OutstandingSectionKey; label: string; through: boolean; rows: OutstandingRow[]; parties: OutstandingParty[]; count: number; owed: number; loanOwed: number; share: number; received: number };
export type OutstandingReport = { sections: OutstandingSection[]; count: number; owed: number; share: number; received: number; only: OutstandingSectionKey[]; asked: OutstandingSectionKey[]; range: MonthRange };

/** Group loans that still owe you something, by section; totals per section and overall. Largest owed first.
 * Sections: Solo, Joint, then one per Through partner (by name, id breaks ties). `asked` empty = all of them. */
export function buildOutstanding(loans: OutstandingLoan[], ownerPartyId: string, asked: OutstandingSectionKey[], range: MonthRange): OutstandingReport {
  const partners = new Map<string, string>();
  for (const loan of loans) if (loan.type === 'EXTERNAL' && loan.through_partner_id) partners.set(loan.through_partner_id, loan.manager_name || 'Through partner');
  const throughKeys = [...partners.entries()].sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0])).map(([id]) => id);
  const all = ['solo', 'joint', ...throughKeys];
  const only = asked.length ? all.filter(key => asked.includes(key)) : all;
  const labelOf = (key: string) => key === 'solo' ? 'Solo' : key === 'joint' ? 'Joint' : `Through · ${partners.get(key)}`;
  const rows: OutstandingRow[] = [];
  for (const loan of loans) {
    if (!['ACTIVE', 'DEFAULTED', 'STOPPED_PAYING'].includes(loan.status)) continue;
    if (range && (loan.agreement_date < range.start || loan.agreement_date > range.end)) continue;
    const section = sectionOf(loan);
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
    return { key, label: labelOf(key), through: key !== 'solo' && key !== 'joint', rows: list, parties: byParty, count: list.length, owed: sum(list, 'ownOwed'), loanOwed: sum(list, 'loanOwed'), share: sum(list, 'ownShare'), received: sum(list, 'ownReceived') };
  });
  return {
    sections, count: rows.length, owed: sum(rows, 'ownOwed'), share: sum(rows, 'ownShare'), received: sum(rows, 'ownReceived'),
    only, asked, range,
  };
}
