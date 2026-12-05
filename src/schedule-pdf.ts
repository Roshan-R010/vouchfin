import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

/** Borrower-facing repayment schedule. Only uses borrower, agreement date, face value and the saved installments. */
export type SchedulePdfInput = {
  borrowerName: string;
  agreementDate: string;
  facePaise: number;
  installments: { dueDate: string; amountPaise: number }[];
};

const PAGE_W = 595, PAGE_H = 842, MARGIN = 50;
const INK = rgb(0.13, 0.16, 0.15), MUTED = rgb(0.42, 0.46, 0.44), BRAND = rgb(0.16, 0.30, 0.25), LINE = rgb(0.84, 0.86, 0.84), HEAD_BG = rgb(0.95, 0.96, 0.95);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const safe = (s: string) => s.normalize('NFKD').replace(/[^\x20-\x7E]/g, '').trim() || 'Borrower';
export const formatDate = (iso: string) => { const [y, m, d] = iso.split('-'); return `${String(Number(d)).padStart(2, '0')} ${MONTHS[Number(m) - 1]} ${y}`; };
export const longDate = (iso: string) => { const [y, m, d] = iso.split('-'); return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`; };
export const weekday = (iso: string) => DAYS[new Date(iso + 'T00:00:00Z').getUTCDay()];
/** Indian digit grouping (1,00,000). Whole rupees show no decimals. */
export function rupeeDigits(paise: number): string {
  const v = BigInt(paise), whole = (v / 100n).toLocaleString('en-IN'), frac = v % 100n;
  return frac === 0n ? whole : `${whole}.${String(frac).padStart(2, '0')}`;
}
/** Compact summary from the real schedule, e.g. "â‚¹1,00,000 Ã— 10 + â‚¹50,000 Ã— 2" (largest amount first). */
export function installmentSummary(amounts: number[]): { paise: number; count: number }[] {
  const counts = new Map<number, number>();
  for (const a of amounts) counts.set(a, (counts.get(a) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[0] - a[0]).map(([paise, count]) => ({ paise, count }));
}

type Run = { t: string } | { m: number };
type Fonts = { regular: PDFFont; bold: PDFFont };

// Standard PDF fonts have no rupee sign, so it is drawn as a small vector mark.
const rupeeWidth = (size: number) => size * 0.62;
function drawRupee(page: PDFPage, x: number, baseline: number, size: number, color = INK) {
  const cap = size * 0.72, w = size * 0.5, thickness = Math.max(0.6, size * 0.075), x0 = x + size * 0.04;
  const P = (u: number, v: number) => ({ x: x0 + u * w, y: baseline + cap * (1 - v) }); // u,v in 0..1, v downward
  const seg = (a: { x: number; y: number }, b: { x: number; y: number }) => page.drawLine({ start: a, end: b, thickness, color, lineCap: 1 });
  seg(P(0, 0), P(1, 0)); seg(P(0, 0.22), P(1, 0.22)); // two bars
  // bowl: top-left -> right curve -> back to the left, then the diagonal leg
  const bez = (t: number) => { const a = [0.1, 0], b = [1.05, 0], c = [1.05, 0.5], d = [0.1, 0.5], m = 1 - t; return P(m * m * m * a[0] + 3 * m * m * t * b[0] + 3 * m * t * t * c[0] + t * t * t * d[0], m * m * m * a[1] + 3 * m * m * t * b[1] + 3 * m * t * t * c[1] + t * t * t * d[1]); };
  let prev = bez(0); for (let k = 1; k <= 10; k++) { const n = bez(k / 10); seg(prev, n); prev = n; }
  seg(P(0, 0.5), P(0.1, 0.5)); seg(P(0.1, 0.5), P(0.95, 1));
}
const runWidth = (runs: Run[], size: number, font: PDFFont) =>
  runs.reduce((w, r) => w + ('t' in r ? font.widthOfTextAtSize(r.t, size) : rupeeWidth(size) + font.widthOfTextAtSize(rupeeDigits(r.m), size)), 0);
function drawRuns(page: PDFPage, runs: Run[], x: number, y: number, size: number, font: PDFFont, color = INK) {
  for (const r of runs) {
    if ('t' in r) { page.drawText(r.t, { x, y, size, font, color }); x += font.widthOfTextAtSize(r.t, size); }
    else {
      drawRupee(page, x, y, size, color); x += rupeeWidth(size);
      const t = rupeeDigits(r.m); page.drawText(t, { x, y, size, font, color }); x += font.widthOfTextAtSize(t, size);
    }
  }
}
const drawRight = (page: PDFPage, runs: Run[], right: number, y: number, size: number, font: PDFFont, color = INK) =>
  drawRuns(page, runs, right - runWidth(runs, size, font), y, size, font, color);

export async function repaymentSchedulePdf(input: SchedulePdfInput): Promise<Buffer> {
  const rows = input.installments;
  const total = rows.reduce((n, r) => n + r.amountPaise, 0);
  if (total !== input.facePaise) throw new Error('The saved schedule does not add up to the loan amount.');

  const doc = await PDFDocument.create();
  doc.setTitle('Repayment Schedule'); doc.setProducer('Priyam Finance'); doc.setCreator('Priyam Finance');
  const fonts: Fonts = { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
  const { regular, bold } = fonts;
  const pages: PDFPage[] = [];
  const right = PAGE_W - MARGIN, contentW = right - MARGIN;
  // Boxed table: S.No | Cheque date | Day | Amount. Big, bold, dark.
  const edges = [MARGIN, MARGIN + 64, MARGIN + 214, MARGIN + 334, right];
  const ROW_H = 40, HEAD_H = 40, FOOTER_Y = 36, PAD = 16, CELL = 16, HEAD = 14;
  const BOX = rgb(0, 0, 0), DARK = rgb(0, 0, 0), HEAD_FILL = rgb(1, 0.92, 0.2), TOTAL_FILL = rgb(1, 0.97, 0.75);

  /** Draws one boxed row whose top edge is at `top`; `fill` paints the row first. */
  const boxRow = (page: PDFPage, top: number, h: number, merged: number[], fill?: ReturnType<typeof rgb>) => {
    if (fill) page.drawRectangle({ x: MARGIN, y: top - h, width: contentW, height: h, color: fill });
    page.drawRectangle({ x: MARGIN, y: top - h, width: contentW, height: h, borderColor: BOX, borderWidth: 1.2 });
    for (let k = 1; k < edges.length - 1; k++) if (!merged.includes(k)) page.drawLine({ start: { x: edges[k], y: top }, end: { x: edges[k], y: top - h }, thickness: 1.2, color: BOX });
  };
  const textY = (top: number, h: number, size: number) => top - h / 2 - size * 0.36;
  const tableHeader = (page: PDFPage, top: number) => {
    boxRow(page, top, HEAD_H, [], HEAD_FILL);
    const ty = textY(top, HEAD_H, HEAD), h = { size: HEAD, font: bold, color: DARK };
    page.drawText('S.NO', { x: edges[0] + PAD, y: ty, ...h });
    page.drawText('CHEQUE DATE', { x: edges[1] + PAD, y: ty, ...h });
    page.drawText('DAY', { x: edges[2] + PAD, y: ty, ...h });
    page.drawText('AMOUNT', { x: right - PAD - bold.widthOfTextAtSize('AMOUNT', HEAD), y: ty, ...h });
    return top - HEAD_H;
  };
  const newPage = (first: boolean) => {
    const page = doc.addPage([PAGE_W, PAGE_H]); pages.push(page);
    if (first) {
      page.drawText('Repayment Schedule', { x: MARGIN, y: 786, size: 22, font: bold, color: INK });
      page.drawLine({ start: { x: MARGIN, y: 772 }, end: { x: right, y: 772 }, thickness: 0.8, color: BRAND });
    } else {
      page.drawText('Repayment Schedule (continued)', { x: right - regular.widthOfTextAtSize('Repayment Schedule (continued)', 9), y: 800, size: 9, font: regular, color: MUTED });
      page.drawLine({ start: { x: MARGIN, y: 790 }, end: { x: right, y: 790 }, thickness: 0.5, color: LINE });
    }
    return page;
  };

  let page = newPage(true), y: number;
  // Loan details: label above value, two columns.
  // labels 13 pt, values 22 pt: the key figures read at a glance
  const LABEL = 13, VALUE = 22;
  const detail = (label: string, runs: Run[], x: number, top: number) => {
    page.drawText(label.toUpperCase(), { x, y: top, size: LABEL, font: bold, color: MUTED });
    drawRuns(page, runs, x, top - 28, VALUE, bold);
  };
  const midX = MARGIN + contentW / 2 + 10;
  // Party name: same size as the values, level with the date; a long name takes a second line above, then shrinks to fit the column.
  const nameW = midX - MARGIN - 16, words = safe(input.borrowerName).slice(0, 38).split(/\s+/);
  let first = words.shift()!;
  while (words.length && bold.widthOfTextAtSize(`${first} ${words[0]}`, VALUE) <= nameW) first += ` ${words.shift()}`;
  const nameLines = words.length ? [first, words.join(' ')] : [first];
  const nameSize = Math.min(VALUE, ...nameLines.map(t => VALUE * nameW / bold.widthOfTextAtSize(t, VALUE)));
  nameLines.forEach((t, i) => page.drawText(t, { x: MARGIN, y: 716 + (nameLines.length - 1 - i) * 28, size: nameSize, font: bold, color: INK }));
  detail('Loan agreement date', [{ t: longDate(input.agreementDate) }], midX, 744);
  detail('Total repayment amount', [{ m: input.facePaise }], MARGIN, 682);
  detail('Number of cheques', [{ t: String(rows.length) }], midX, 682);
  // Installment summary, wrapped to the content width.
  page.drawText('INSTALLMENT SUMMARY', { x: MARGIN, y: 620, size: LABEL, font: bold, color: MUTED });
  const parts: Run[][] = installmentSummary(rows.map(r => r.amountPaise)).map(s => [{ m: s.paise }, { t: ` × ${s.count}` }]);
  let line: Run[] = [], ly = 592;
  for (const part of parts) {
    const next = line.length ? [...line, { t: '  +  ' }, ...part] : part;
    if (line.length && runWidth(next, VALUE, bold) > contentW) { drawRuns(page, line, MARGIN, ly, VALUE, bold); ly -= 29; line = [{ t: '+  ' }, ...part]; } else line = next;
  }
  drawRuns(page, line, MARGIN, ly, VALUE, bold);
  y = ly - 34;

  y = tableHeader(page, y + 10);
  rows.forEach((r, i) => {
    if (y - ROW_H < FOOTER_Y + 24) { page = newPage(false); y = tableHeader(page, 770); }
    boxRow(page, y, ROW_H, []);
    const ty = textY(y, ROW_H, CELL);
    page.drawText(String(i + 1), { x: edges[0] + PAD, y: ty, size: CELL, font: bold, color: DARK });
    page.drawText(formatDate(r.dueDate), { x: edges[1] + PAD, y: ty, size: CELL, font: bold, color: DARK });
    page.drawText(weekday(r.dueDate), { x: edges[2] + PAD, y: ty, size: CELL, font: bold, color: DARK });
    drawRight(page, [{ m: r.amountPaise }], right - PAD, ty, CELL, bold, DARK);
    y -= ROW_H;
  });

  // Total row: one merged label cell plus the amount, kept on the same page as the last rows.
  const TOTAL_H = 44, TOTAL = 17;
  if (y - TOTAL_H < FOOTER_Y + 24) { page = newPage(false); y = tableHeader(page, 770); }
  boxRow(page, y, TOTAL_H, [1, 2], TOTAL_FILL);
  page.drawRectangle({ x: MARGIN, y: y - TOTAL_H, width: contentW, height: TOTAL_H, borderColor: BOX, borderWidth: 1.8 });
  const tty = textY(y, TOTAL_H, TOTAL), label = `TOTAL  (${rows.length} cheques)`;
  page.drawText(label, { x: edges[3] - PAD - bold.widthOfTextAtSize(label, TOTAL), y: tty, size: TOTAL, font: bold, color: DARK });
  drawRight(page, [{ m: total }], right - PAD, tty, TOTAL, bold, DARK);

  pages.forEach((p, i) => {
    p.drawLine({ start: { x: MARGIN, y: FOOTER_Y + 14 }, end: { x: right, y: FOOTER_Y + 14 }, thickness: 0.4, color: LINE });
    const label = `Page ${i + 1} of ${pages.length}`;
    p.drawText(label, { x: right - regular.widthOfTextAtSize(label, 8.5), y: FOOTER_Y, size: 8.5, font: regular, color: MUTED });
  });
  return Buffer.from(await doc.save());
}
