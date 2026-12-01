// My collections loan-type filter: Solo / Joint, Ganesh, True Finance. Pure, no I/O.
export const COLLECTION_SECTIONS = ['self', 'ganesh', 'trueFinance'] as const;
export type CollectionSectionKey = typeof COLLECTION_SECTIONS[number];

/** `only` query value → chosen keys in page order. Empty or nothing recognised means all of them. */
export function parseCollectionSections(only: string | null | undefined): CollectionSectionKey[] {
  const asked = new Set(String(only || '').split(','));
  const chosen = COLLECTION_SECTIONS.filter(key => asked.has(key));
  return chosen.length ? chosen : [...COLLECTION_SECTIONS];
}

type Section = { key: string; count: number; amount: number };
type Leftover = { rows: { section: string; amount_paise: number }[]; count: number; amount: number };
/** Keep only the chosen sections (and yet-to-collect rows); totals are recomputed from what is left. */
export function filterCollectionSections<R extends { sections: Section[]; count: number; amount: number; yetToCollect?: Leftover }>(report: R, keys: readonly string[]): R {
  const sections = report.sections.filter(section => keys.includes(section.key));
  const filtered = { ...report, sections, count: sections.reduce((n, s) => n + s.count, 0), amount: sections.reduce((n, s) => n + s.amount, 0) };
  if (report.yetToCollect) {
    const rows = report.yetToCollect.rows.filter(row => keys.includes(row.section));
    filtered.yetToCollect = { rows, count: rows.length, amount: rows.reduce((n, r) => n + r.amount_paise, 0) };
  }
  return filtered;
}
