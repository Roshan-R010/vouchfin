#!/usr/bin/env node
// Port the Vouch motion system into a sibling codebase (priyamfin).
//
// SCOPE: the motion system and the button labels only — the dot, the row exit, the loan
// page's floating date forms, the two-press bulk bar, and "Paid" on the result buttons.
// It does NOT carry the removal of the Through "Cancel" feature: that one spans the
// schema, a migration, the service layer and a dozen tests, which is a patch series, not a
// text swap. The two trees share ancestry — cherry-pick that commit over there instead.
// Because of that, the swaps below still post Through Paid to /installments/:id/decision,
// which is the route the target still serves.
//
//   node scripts/port-motion.mjs "C:\\Users\\arunr\\Downloads\\finfam\\finance"
//   node scripts/port-motion.mjs "...\\finance" --apply
//
// Dry run by default — it reports what it would do and writes nothing.
// Pass --apply to write. All-or-nothing: if any anchor is missing the script aborts
// before touching a single file, so a half-ported repo is not possible. Already-applied
// steps are skipped, so re-running is safe.
//
// The two repos share ancestry but have drifted (priyamfin has no settings.css or
// home.css), so every anchor below is a pattern present in BOTH, never a literal copy
// of one repo's line.
//
// The injected JS lives in scripts/motion-patch/ as plain files, not as string literals
// in here: that code contains ${...} template placeholders, which no amount of String.raw
// stops from interpolating. Keep those files in sync with public/app.js.

import { readFile, writeFile, copyFile, access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [, , targetArg, ...flags] = process.argv;
const apply = flags.includes('--apply');

if (!targetArg) {
  console.error('Usage: node scripts/port-motion.mjs <path-to-target-repo> [--apply]');
  process.exit(1);
}

const here = resolve(fileURLToPath(new URL('..', import.meta.url)));
const target = resolve(targetArg);
const p = (...parts) => join(target, ...parts);
const exists = async f => { try { await access(f); return true; } catch { return false; } };
const patch = name => readFile(join(here, 'scripts', 'motion-patch', name), 'utf8');

const LINK = '  <link rel="stylesheet" href="/motion.css">';
const PILL_LINE = "const pill=(text,tone='')=>`<span class=\"pill ${tone}\">${esc(text)}</span>`;";

/* The installment status expression. Verified identical in both repos — not assumed.
   If it drifts, the step reports and the run aborts. */
const STATUS_FROM = "?pill('Cancelled','gray'):i.cheque_status==='PASSED'?pill('Passed')";
const STATUS_SWAPS = [
  ["i.cheque_status==='PASSED'?pill('Passed')", "i.cheque_status==='PASSED'?dot('Passed','green')"],
  ["i.cheque_status==='LATE'?pill(lateLabel(null),'red')", "i.cheque_status==='LATE'?dot(lateLabel(null),'red')"],
  ["i.paid_paise>=i.amount_paise?pill('Paid')", "i.paid_paise>=i.amount_paise?dot('Paid','green')"],
  ["dueOf(i)<localDate()?pill('Pending','amber'):pill('Scheduled','gray')", "dueOf(i)<localDate()?dot('Pending','amber'):dot('Scheduled','gray')"]
];

/* The old Yesterday's Cheques handler, matched by pattern so the 'Saving…' ellipsis
   cannot break the match on an encoding difference. */
const OLD_HANDLER = /if\(!confirm\('Confirm this cheque as Passed[\s\S]*?finally\{resultBusy=false;\}\}\);/;
const OLD_GUARD = '{if(resultBusy)return;const status=button.dataset.status;';
const NEW_RESYNC = [
  '// Passed is one click: the button becomes the green dot, then the row leaves. No',
  '  // confirmation dialog — a second ask in front of this defeats the point, and the Undo',
  '  // Passed menu item is still the safety net. Rows are independent, so a whole stack can',
  '  // be clicked straight down; the list only re-reads once the clicking stops.',
  '  let resyncTimer=null;',
  '  const resync=()=>{clearTimeout(resyncTimer);resyncTimer=setTimeout(()=>renderCheques(view,selectedDate),600);};'
].join('\n');

/* The loan page. Anchors and replacements live in motion-patch/loan-swaps.json rather
   than here: they are full of ${...} template placeholders, which a JS string literal in
   this file would interpolate (the same trap the injected helpers hit). JSON cannot. */
const ROW_EXIT_ANCHOR = '// Row exit. A <tr> cannot animate its own height';
/* The two trees differ in line endings (this one is CRLF on Windows), and a multi-line
   anchor written with \n silently matches nothing in a CRLF file. Every multi-line
   pattern is fitted to the file it is being matched against. */
const fit = (file, s) => (file.includes('\r\n') ? s.replace(/\r?\n/g, '\r\n') : s.replace(/\r\n/g, '\n'));
const LOAN_SWAPS = JSON.parse(await readFile(join(here, 'scripts', 'motion-patch', 'loan-swaps.json'), 'utf8'));
/* Each helper is guarded on its own: a target can already hold one and still need the
   next, which is exactly what happens when this script is run again after it grows. */
/* The tests travel with the behaviour: an assertion pinning the old markup would fail in
   the target the moment the new markup lands there. */
const TEST_SWAPS = JSON.parse(await readFile(join(here, 'scripts', 'motion-patch', 'test-swaps.json'), 'utf8'));
const LOAN_HELPERS = [
  ['function openRowForm(', 'row-form.js', 'openRowForm() added: the date form opens where the button stood'],
  ['async function pressResult(', 'loan-helpers.js', 'pressResult() added: press through to the dot, row stays'],
];

const steps = [];
const problems = [];
const note = (name, state, detail = '') => steps.push({ name, state, detail });
const didEdit = prefix => steps.some(s => s.name.startsWith(prefix) && s.state === 'edit');

/* ---- 1. motion.css ------------------------------------------------------ */
const srcCss = join(here, 'public', 'motion.css');
const dstCss = p('public', 'motion.css');
if (!(await exists(srcCss))) problems.push('source public/motion.css is missing in this repo');
else if (!(await exists(dstCss))) note('public/motion.css', 'copy', 'new file, cannot conflict');
else if ((await readFile(srcCss, 'utf8')) === (await readFile(dstCss, 'utf8'))) note('public/motion.css', 'skip', 'identical already');
else note('public/motion.css', 'copy', 'refreshed — this file is owned by the motion system, not hand-edited there');

/* ---- 2. index.html link ------------------------------------------------- */
const idxPath = p('public', 'index.html');
let idx = (await exists(idxPath)) ? await readFile(idxPath, 'utf8') : null;
if (idx === null) problems.push('public/index.html not found in the target');
else if (idx.includes('motion.css')) note('public/index.html', 'skip', 'link already present');
else {
  const links = [...idx.matchAll(/^[ \t]*<link rel="stylesheet" href="\/[^"]+\.css">[ \t]*$/gm)];
  if (!links.length) problems.push('public/index.html: found no local <link rel="stylesheet"> to anchor to');
  else {
    const last = links[links.length - 1];
    const at = last.index + last[0].length;
    idx = idx.slice(0, at) + '\n' + LINK + idx.slice(at);
    note('public/index.html', 'edit', `link added after ${last[0].trim()}`);
  }
}

/* ---- 3 + 4. server.prisma.ts -------------------------------------------- */
const srvPath = p('server.prisma.ts');
let srv = (await exists(srvPath)) ? await readFile(srvPath, 'utf8') : null;
if (srv === null) problems.push('server.prisma.ts not found in the target');
else {
  if (srv.includes("'/motion.css'")) note('server.prisma.ts allowlist', 'skip', 'already listed');
  else if (!srv.includes("'/app.js':'text/javascript'}")) problems.push("server.prisma.ts: staticFiles anchor '/app.js' not found");
  else {
    srv = srv.replace("'/app.js':'text/javascript'}", "'/motion.css':'text/css','/app.js':'text/javascript'}");
    note('server.prisma.ts allowlist', 'edit', "added '/motion.css':'text/css' — without this it 404s");
  }

  if (/'motion\.css'[^:]/.test(srv)) note('server.prisma.ts dev list', 'skip', 'already listed');
  else if (!srv.includes("'app.js'];")) note('server.prisma.ts dev list', 'skip', 'no __dev/revision list in this repo');
  else {
    srv = srv.replace("'app.js'];", "'motion.css','app.js'];");
    note('server.prisma.ts dev list', 'edit', "added 'motion.css' so dev reload sees it");
  }
}

/* ---- 5, 6, 7. app.js ----------------------------------------------------- */
const appPath = p('public', 'app.js');
let appjs = (await exists(appPath)) ? await readFile(appPath, 'utf8') : null;
if (appjs === null) problems.push('public/app.js not found in the target');
else {
  // 5. helpers: dot(), confirmPress(), collapseRow()
  if (appjs.includes('function confirmPress(')) note('app.js helpers', 'skip', 'already present');
  else if (!appjs.includes(PILL_LINE)) problems.push('public/app.js: pill() helper line differs — port this one by hand');
  else {
    const helpers = (await patch('app-helpers.js')).trimEnd();
    appjs = appjs.replace(PILL_LINE, PILL_LINE + '\n' + helpers);
    note('app.js helpers', 'edit', 'dot(), confirmPress(), collapseRow() added beside pill()');
  }

  // 6. the status column
  if (!appjs.includes(STATUS_FROM)) {
    if (appjs.includes("dot('Passed','green')")) note('app.js status column', 'skip', 'already using dots');
    else problems.push('public/app.js: the installment status expression differs — port this one by hand');
  } else {
    for (const [from, to] of STATUS_SWAPS) {
      if (!appjs.includes(from)) { problems.push(`public/app.js: status branch not found: ${from.slice(0, 48)}…`); break; }
      appjs = appjs.replace(from, to);
    }
    note('app.js status column', 'edit', 'Passed/Paid green, Pending amber, Late red, Scheduled grey; Cancelled stays a text pill');
  }

  // 7. Yesterday's Cheques: one-click Passed, dot, row exit
  if (appjs.includes('confirmPress(button)')) note('app.js cheque handler', 'skip', 'already using the confirm animation');
  else if (!OLD_HANDLER.test(appjs)) problems.push('public/app.js: the .cheque-result handler differs — port the confirm animation by hand');
  else if (!appjs.includes(OLD_GUARD)) problems.push('public/app.js: the .cheque-result click guard differs — port by hand');
  else {
    const body = (await patch('cheque-handler.js')).trimEnd();
    appjs = appjs.replace(OLD_GUARD, '{const status=button.dataset.status;');
    appjs = appjs.replace('let resultBusy=false;', NEW_RESYNC);
    appjs = appjs.replace(OLD_HANDLER, body);
    note('app.js cheque handler', 'edit', 'one-click Passed: button becomes the dot, row collapses out, confirm() dialog removed');
  }

  /* 8-11. The loan page. Same press-to-dot, but NO row exit: Installment Details is a
     record, and a row that vanished there would take its history off the screen. The
     date forms also stop pushing the row taller — that part is pure CSS, in motion.css. */
  for (const [guard, file, detail] of LOAN_HELPERS) {
    const name = 'app.js ' + file.replace('.js', '');
    if (appjs.includes(guard)) { note(name, 'skip', 'already present'); continue; }
    if (!appjs.includes(ROW_EXIT_ANCHOR)) { problems.push('public/app.js: row-exit comment not found — port the loan page by hand'); break; }
    const helper = (await patch(file)).trimEnd();
    appjs = appjs.replace(ROW_EXIT_ANCHOR, fit(appjs, helper + '\n') + ROW_EXIT_ANCHOR);
    note(name, 'edit', detail);
  }

  for (const swap of LOAN_SWAPS) {
    const { name, detail } = swap;
    if (appjs.includes(fit(appjs, swap.done))) { note(name, 'skip', 'already applied'); continue; }
    /* The trees have drifted in places (priyamfin's late form carries its own
       data-placeholder and no label), so a step may know more than one shape of the
       code it is replacing. The first that matches wins; none matching is an abort. */
    const hit = swap.variants.find(v => appjs.includes(fit(appjs, v.from)));
    if (!hit) { problems.push(`public/app.js: ${name} anchor not found — port by hand`); continue; }
    appjs = appjs.replace(fit(appjs, hit.from), fit(appjs, hit.to));
    note(name, 'edit', detail + (swap.variants.indexOf(hit) ? ' (matched this repo\'s own shape)' : ''));
  }
}

/* ---- report, then write only if everything is sound ---------------------- */
console.log(`\nTarget: ${target}`);
console.log(`Mode:   ${apply ? 'APPLY — files will be written' : 'dry run — nothing will be written'}\n`);
for (const s of steps) console.log(`  ${s.state === 'skip' ? '·' : '+'} ${s.name.padEnd(28)} ${s.state.padEnd(5)} ${s.detail}`);

/* ---- 12. the tests that pin the markup ----------------------------------- */
const testEdits = [];
for (const swap of TEST_SWAPS) {
  const path = p(...swap.file.split('/'));
  if (!(await exists(path))) { note(swap.name, 'skip', `${swap.file} not in this repo`); continue; }
  const text = await readFile(path, 'utf8');
  if (text.includes(fit(text, swap.done))) { note(swap.name, 'skip', 'already applied'); continue; }
  const hit = swap.variants.find(v => text.includes(fit(text, v.from)));
  if (!hit) { problems.push(`${swap.file}: ${swap.name} anchor not found — update that assertion by hand`); continue; }
  testEdits.push([path, text.replace(fit(text, hit.from), fit(text, hit.to))]);
  note(swap.name, 'edit', swap.detail);
}

if (problems.length) {
  console.error('\nAborted. Nothing was written:\n');
  for (const m of problems) console.error(`  ! ${m}`);
  console.error('\nThe two codebases have drifted at these points. Fix or port them by hand.\n');
  process.exit(1);
}
const edits = steps.filter(s => s.state !== 'skip').length;
if (!edits) { console.log('\nNothing to do — the motion system is already ported.\n'); process.exit(0); }
if (!apply) { console.log(`\n${edits} change(s) ready. Re-run with --apply to write them.\n`); process.exit(0); }

if (steps.find(s => s.name === 'public/motion.css')?.state === 'copy') await copyFile(srcCss, dstCss);
if (idx !== null && didEdit('public/index.html')) await writeFile(idxPath, idx);
if (srv !== null && didEdit('server.prisma.ts')) await writeFile(srvPath, srv);
if (appjs !== null && didEdit('app.js')) await writeFile(appPath, appjs);
for (const [path, text] of testEdits) await writeFile(path, text);

console.log(`\nDone — ${edits} change(s) written. Restart that app, then open a cheque worklist.\n`);
