// My collections filter: 'self' (Solo / Joint) and one key per Through partner (their party id). Pure, no I/O.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `only` query value → the keys asked for. Unknown keys are dropped; an empty result means all sections. */
export function parseCollectionSections(only: string | null | undefined): string[] {
  return [...new Set(String(only || '').split(',').map(key => key.trim()).filter(key => key === 'self' || UUID.test(key)))];
}

type Section = { key: string; count: number; amount: number };
type Leftover = { rows: { section: string; amount_paise: number }[]; count: number; amount: number };
/** Keep only the chosen sections (and yet-to-collect rows); totals are recomputed from what is left. No keys = all. */
export function filterCollectionSections<R extends { sections: Section[]; count: number; amount: number; yetToCollect?: Leftover }>(report: R, asked: readonly string[]): R {
  const keys = asked.length ? asked : report.sections.map(section => section.key);
  const sections = report.sections.filter(section => keys.includes(section.key));
  const filtered = { ...report, sections, count: sections.reduce((n, s) => n + s.count, 0), amount: sections.reduce((n, s) => n + s.amount, 0) };
  if (report.yetToCollect) {
    const rows = report.yetToCollect.rows.filter(row => keys.includes(row.section));
    filtered.yetToCollect = { rows, count: rows.length, amount: rows.reduce((n, r) => n + r.amount_paise, 0) };
  }
  return filtered;
}
