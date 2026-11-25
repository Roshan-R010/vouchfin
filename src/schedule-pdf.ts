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
  const col = { no: MARGIN + 14, date: MARGIN + 80, day: MARGIN + 220 };
  const ROW_H = 26, FOOTER_Y = 36;

  const tableHeader = (page: PDFPage, y: number) => {
    page.drawRectangle({ x: MARGIN, y: y - 8, width: contentW, height: 26, color: HEAD_BG });
    const h = { size: 9, font: bold, color: MUTED };
    page.drawText('NO.', { x: col.no, y, ...h }); page.drawText('CHEQUE DATE', { x: col.date, y, ...h });
    page.drawText('DAY', { x: col.day, y, ...h });
    page.drawText('AMOUNT', { x: right - 14 - bold.widthOfTextAtSize('AMOUNT', 9), y, ...h });
    return y - 26;
  };
  const newPage = (first: boolean) => {
    const page = doc.addPage([PAGE_W, PAGE_H]); pages.push(page);
    if (first) {
      page.drawText('PRIYAM FINANCE', { x: MARGIN, y: 790, size: 12, font: bold, color: BRAND });
      page.drawText('Repayment Schedule', { x: MARGIN, y: 758, size: 22, font: bold, color: INK });
      page.drawLine({ start: { x: MARGIN, y: 744 }, end: { x: right, y: 744 }, thickness: 0.8, color: BRAND });
    } else {
      page.drawText('PRIYAM FINANCE', { x: MARGIN, y: 800, size: 9, font: bold, color: BRAND });
      page.drawText('Repayment Schedule (continued)', { x: right - regular.widthOfTextAtSize('Repayment Schedule (continued)', 9), y: 800, size: 9, font: regular, color: MUTED });
      page.drawLine({ start: { x: MARGIN, y: 790 }, end: { x: right, y: 790 }, thickness: 0.5, color: LINE });
    }
    return page;
  };

  let page = newPage(true), y: number;
  // Loan details: label above value, two columns.
  const detail = (label: string, runs: Run[], x: number, top: number) => {
    page.drawText(label.toUpperCase(), { x, y: top, size: 8, font: bold, color: MUTED });
    drawRuns(page, runs, x, top - 17, 12, bold);
  };
  const midX = MARGIN + contentW / 2 + 10;
  drawRuns(page, [{ t: safe(input.borrowerName).slice(0, 38) }], MARGIN, 699, 14, bold);
  detail('Loan agreement date', [{ t: longDate(input.agreementDate) }], midX, 716);
  detail('Total repayment amount', [{ m: input.facePaise }], MARGIN, 668);
  detail('Number of cheques', [{ t: String(rows.length) }], midX, 668);
  // Installment summary, wrapped to the content width.
  page.drawText('INSTALLMENT SUMMARY', { x: MARGIN, y: 620, size: 8, font: bold, color: MUTED });
  const parts: Run[][] = installmentSummary(rows.map(r => r.amountPaise)).map(s => [{ m: s.paise }, { t: ` × ${s.count}` }]);
  let line: Run[] = [], ly = 603;
  for (const part of parts) {
    const next = line.length ? [...line, { t: '  +  ' }, ...part] : part;
    if (line.length && runWidth(next, 12, bold) > contentW) { drawRuns(page, line, MARGIN, ly, 12, bold); ly -= 17; line = part; } else line = next;
  }
  drawRuns(page, line, MARGIN, ly, 12, bold);
  y = ly - 36;

  y = tableHeader(page, y) - 10;
  rows.forEach((r, i) => {
    if (y < FOOTER_Y + 50) { page = newPage(false); y = tableHeader(page, 760) - 10; }
    page.drawText(String(i + 1), { x: col.no, y, size: 10.5, font: regular, color: MUTED });
    page.drawText(formatDate(r.dueDate), { x: col.date, y, size: 10.5, font: regular, color: INK });
    page.drawText(weekday(r.dueDate), { x: col.day, y, size: 10.5, font: regular, color: MUTED });
    drawRight(page, [{ m: r.amountPaise }], right - 14, y, 10.5, regular);
    page.drawLine({ start: { x: MARGIN, y: y - 9 }, end: { x: right, y: y - 9 }, thickness: 0.4, color: LINE });
    y -= ROW_H;
  });

  // Totals stay together on one page.
  if (y < FOOTER_Y + 70) { page = newPage(false); y = 760; }
  y -= 6;
  page.drawLine({ start: { x: MARGIN, y: y + 16 }, end: { x: right, y: y + 16 }, thickness: 1, color: BRAND });
  page.drawText(`Total cheques: ${rows.length}`, { x: col.no, y: y - 4, size: 11, font: bold, color: INK });
  page.drawText('Grand total', { x: col.day, y: y - 4, size: 11, font: bold, color: INK });
  drawRight(page, [{ m: total }], right - 14, y - 4, 11, bold);

  pages.forEach((p, i) => {
    p.drawLine({ start: { x: MARGIN, y: FOOTER_Y + 14 }, end: { x: right, y: FOOTER_Y + 14 }, thickness: 0.4, color: LINE });
    p.drawText('Priyam Finance', { x: MARGIN, y: FOOTER_Y, size: 8.5, font: regular, color: MUTED });
    const label = `Page ${i + 1} of ${pages.length}`;
    p.drawText(label, { x: right - regular.widthOfTextAtSize(label, 8.5), y: FOOTER_Y, size: 8.5, font: regular, color: MUTED });
  });
  return Buffer.from(await doc.save());
}
