import { buildPdf, formatAmount, safe, shortDate, textWidth } from './cheque-pdf.ts';
import type { OutstandingReport } from './domain/outstanding.ts';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (ym: string) => { const [y, m] = ym.split('-'); return `${MONTHS[Number(m) - 1]} ${y}`; };
const ascii = (value: string) => value.replace(/ · /g, ' - ');
export type OutstandingView = 'detailed' | 'short';
export const parseOutstandingView = (value: string | null | undefined): OutstandingView => value === 'short' ? 'short' : 'detailed';

/**
 * Outstanding amount owed to Ayyappan. Detailed (default): per type, one line per party with their outstanding and a
 * subtotal, then Overall. Short: one line per type and the total. A4, Helvetica.
 */
export function outstandingPdf(report: OutstandingReport, today: string, view: OutstandingView = 'detailed'): Buffer {
  const INK = '0.10 0.13 0.11', MUTED = '0.42 0.45 0.43';
  const LEFT = 42, RIGHT = 553, NAME_X = 50, AMOUNT_R = 545;
  const pages: string[][] = [];
  let page: string[] = [], y = 0;
  const text = (font: 'F1' | 'F2', size: number, x: number, yy: number, value: string, color = INK) =>
    page.push(`${color} rg`, 'BT', `/${font} ${size} Tf`, `${x.toFixed(2)} ${yy.toFixed(2)} Td`, `(${safe(value)}) Tj`, 'ET');
  const right = (font: 'F1' | 'F2', size: number, r: number, yy: number, value: string, color = INK) => text(font, size, r - textWidth(value, size), yy, value, color);
  const band = (top: number, height: number, fill: string) => page.push(`${fill} rg`, `${LEFT} ${(top - height).toFixed(2)} ${RIGHT - LEFT} ${height} re f`);
  const rule = (yy: number, color = '0.86 0.88 0.85', width = 0.6) => page.push(`${color} RG`, `${width} w`, `${LEFT} ${yy.toFixed(2)} m ${RIGHT} ${yy.toFixed(2)} l S`);

  const scope = report.range ? `Loans started ${monthLabel(report.range.from)}${report.range.to !== report.range.from ? ' to ' + monthLabel(report.range.to) : ''}` : 'All loans';
  const types = report.only.length === 4 ? 'All loan types' : report.sections.map(s => ascii(s.label)).join(', ');
  const newPage = () => {
    page = []; pages.push(page);
    if (pages.length === 1) {
      text('F2', 18, LEFT, 792, 'OUTSTANDING AMOUNT');
      text('F1', 10, LEFT, 772, `${scope}  |  ${types}  |  ${view === 'short' ? 'Short' : 'Detailed'}  |  As of ${shortDate(today)}`, MUTED);
      text('F2', 12, LEFT, 750, `Total outstanding: INR ${formatAmount(report.owed)}  (${report.count} loan${report.count === 1 ? '' : 's'})`);
      y = 728;
    } else y = 800;
  };
  const need = (space: number, again?: () => void) => { if (y - space < 50) { newPage(); again?.(); } };
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

  newPage();
  if (view === 'detailed') {
    if (!report.count) { text('F1', 11, LEFT, y - 14, 'Nothing is owed in this selection.'); y -= 30; }
    for (const section of report.sections) {
      if (!section.parties.length) continue;
      const bar = (continued = false) => {
        band(y, 24, '0.88 0.93 0.98');
        text('F2', 11.5, NAME_X, y - 16, `${ascii(section.label)}${continued ? ' (continued)' : ''}`);
        right('F2', 8.5, AMOUNT_R, y - 16, 'OUTSTANDING', MUTED);
        y -= 30;
      };
      need(80); bar();
      for (const party of section.parties) {
        const notes = [party.loans > 1 ? plural(party.loans, 'loan') : '', party.defaulted ? 'Defaulted' : '', party.untracked ? 'No collections recorded' : ''].filter(Boolean).join('  |  ');
        need(notes ? 30 : 22, () => bar(true));
        text('F1', 10.5, NAME_X, y - 12, party.name.slice(0, 60));
        right('F2', 10.5, AMOUNT_R, y - 12, formatAmount(party.owed));
        if (notes) { text('F1', 8, NAME_X, y - 23, notes, MUTED); rule(y - 29); y -= 31; } else { rule(y - 18); y -= 21; }
      }
      need(26);
      text('F2', 10.5, NAME_X, y - 14, `${ascii(section.label)} total`);
      right('F2', 10.5, AMOUNT_R, y - 14, formatAmount(section.owed));
      rule(y - 21, INK, 0.8); y -= 38;
    }
  }
  need(60 + report.sections.length * 22);
  band(y, 24, '0.92 0.93 0.91'); text('F2', 12, NAME_X, y - 16, view === 'short' ? 'Outstanding by type' : 'Overall'); y -= 32;
  for (const section of report.sections) {
    text('F1', 10.5, NAME_X, y - 11, `${ascii(section.label)}  (${plural(section.count, 'loan')})`);
    right('F1', 10.5, AMOUNT_R, y - 11, formatAmount(section.owed));
    y -= 22;
  }
  rule(y - 2, INK, 1);
  text('F2', 12, NAME_X, y - 18, 'Total outstanding');
  right('F2', 12, AMOUNT_R, y - 18, `INR ${formatAmount(report.owed)}`);
  pages.forEach((commands, index) => { page = commands; text('F1', 8.5, LEFT, 30, `Page ${index + 1} of ${pages.length}`, MUTED); });
  return buildPdf(pages);
}
