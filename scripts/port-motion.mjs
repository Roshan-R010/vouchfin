#!/usr/bin/env node
// Port the Vouch motion system into a sibling codebase (priyamfin).
//
//   node scripts/port-motion.mjs "C:\\Users\\arunr\\Downloads\\finfam\\finance"
//   node scripts/port-motion.mjs "...\\finance" --apply
//
// Dry run by default — it reports what it would do and writes nothing.
// Pass --apply to write. All-or-nothing: if any anchor is missing the script
// aborts before touching a single file, so a half-ported repo is not possible.
// Already-applied steps are skipped, so re-running is safe.
//
// The two repos share ancestry but have drifted (priyamfin has no settings.css
// or home.css), so every anchor below is a pattern that exists in BOTH, never a
// literal copy of one repo's line.

import { readFile, writeFile, copyFile, access } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const [, , targetArg, ...flags] = process.argv;
const apply = flags.includes('--apply');

if (!targetArg) {
  console.error('Usage: node scripts/port-motion.mjs <path-to-target-repo> [--apply]');
  process.exit(1);
}

const here = resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const target = resolve(targetArg);
const p = (...parts) => join(target, ...parts);

const exists = async f => { try { await access(f); return true; } catch { return false; } };

/* The one line of CSS to add to index.html, and the JS helper. Kept here so the
   script is the single source of truth for what "the motion system" means. */
const LINK = '  <link rel="stylesheet" href="/motion.css">';
const DOT_HELPER = [
  '// Status dot (motion.css). The Installment Details column shows status as a bare dot,',
  '// so colour alone carries the meaning — title + aria-label are mandatory, never drop them.',
  "const dot=(label,tone='')=>`<span class=\"sdot ${tone}\" role=\"img\" title=\"${esc(label)}\" aria-label=\"${esc(label)}\"></span>`;"
].join('\n');

const PILL_LINE = "const pill=(text,tone='')=>`<span class=\"pill ${tone}\">${esc(text)}</span>`;";

/* The installment status expression. Identical in both repos today — verified,
   not assumed. If it ever drifts, this step reports and the run aborts. */
const STATUS_FROM = "?pill('Cancelled','gray'):i.cheque_status==='PASSED'?pill('Passed')";
const STATUS_SWAPS = [
  ["i.cheque_status==='PASSED'?pill('Passed')", "i.cheque_status==='PASSED'?dot('Passed','green')"],
  ["i.cheque_status==='LATE'?pill(lateLabel(null),'red')", "i.cheque_status==='LATE'?dot(lateLabel(null),'red')"],
  ["i.paid_paise>=i.amount_paise?pill('Paid')", "i.paid_paise>=i.amount_paise?dot('Paid','green')"],
  ["dueOf(i)<localDate()?pill('Pending','amber'):pill('Scheduled','gray')", "dueOf(i)<localDate()?dot('Pending','amber'):dot('Scheduled','gray')"]
];

const steps = [];
const problems = [];
const note = (name, state, detail = '') => steps.push({ name, state, detail });

/* ---- 1. motion.css ------------------------------------------------------ */
const srcCss = join(here, 'public', 'motion.css');
const dstCss = p('public', 'motion.css');
if (!(await exists(srcCss))) problems.push('source public/motion.css is missing in this repo');
else if (await exists(dstCss)) note('public/motion.css', 'skip', 'already present — delete it first to refresh');
else note('public/motion.css', 'copy', 'new file, cannot conflict');

/* ---- 2. index.html link ------------------------------------------------- */
const idxPath = p('public', 'index.html');
let idx = (await exists(idxPath)) ? await readFile(idxPath, 'utf8') : null;
if (idx === null) problems.push('public/index.html not found in the target');
else if (idx.includes('motion.css')) note('public/index.html', 'skip', 'link already present');
else {
  // after the LAST local stylesheet link, whatever that file happens to be
  const links = [...idx.matchAll(/^[ \t]*<link rel="stylesheet" href="\/[^"]+\.css">[ \t]*$/gm)];
  if (!links.length) problems.push('public/index.html: found no local <link rel="stylesheet"> to anchor to');
  else {
    const last = links[links.length - 1];
    const at = last.index + last[0].length;
    idx = idx.slice(0, at) + '\n' + LINK + idx.slice(at);
    note('public/index.html', 'edit', `link added after ${last[0].trim()}`);
  }
}

/* ---- 3 + 4. server.prisma.ts: allowlist and dev-revision list ----------- */
const srvPath = p('server.prisma.ts');
let srv = (await exists(srvPath)) ? await readFile(srvPath, 'utf8') : null;
if (srv === null) problems.push('server.prisma.ts not found in the target');
else {
  if (srv.includes("'/motion.css'")) note('server.prisma.ts allowlist', 'skip', 'already listed');
  else if (!srv.includes("'/app.js':'text/javascript'}")) problems.push("server.prisma.ts: staticFiles anchor '/app.js' not found");
  else {
    srv = srv.replace("'/app.js':'text/javascript'}", "'/motion.css':'text/css','/app.js':'text/javascript'}");
    note('server.prisma.ts allowlist', 'edit', "added '/motion.css':'text/css'");
  }

  if (/'motion\.css'[^:]/.test(srv)) note('server.prisma.ts dev list', 'skip', 'already listed');
  else if (!srv.includes("'app.js'];")) note('server.prisma.ts dev list', 'skip', 'no __dev/revision list in this repo');
  else {
    srv = srv.replace("'app.js'];", "'motion.css','app.js'];");
    note('server.prisma.ts dev list', 'edit', "added 'motion.css' so dev reload sees it");
  }
}

/* ---- 5 + 6. app.js: dot() helper and the status swap -------------------- */
const appPath = p('public', 'app.js');
let appjs = (await exists(appPath)) ? await readFile(appPath, 'utf8') : null;
if (appjs === null) problems.push('public/app.js not found in the target');
else {
  if (appjs.includes('const dot=(label,tone=')) note('app.js dot() helper', 'skip', 'already present');
  else if (!appjs.includes(PILL_LINE)) problems.push('public/app.js: pill() helper line differs — port this one by hand');
  else {
    appjs = appjs.replace(PILL_LINE, PILL_LINE + '\n' + DOT_HELPER);
    note('app.js dot() helper', 'edit', 'added beside pill()');
  }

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
}

/* ---- report, then write only if everything is sound --------------------- */
console.log(`\nTarget: ${target}`);
console.log(`Mode:   ${apply ? 'APPLY — files will be written' : 'dry run — nothing will be written'}\n`);
for (const s of steps) {
  const mark = s.state === 'edit' ? '+' : '·';
  console.log(`  ${mark} ${s.name.padEnd(28)} ${s.state.padEnd(5)} ${s.detail}`);
}
if (problems.length) {
  console.error('\nAborted. Nothing was written:\n');
  for (const m of problems) console.error(`  ! ${m}`);
  console.error('\nThe two codebases have drifted at these points. Fix or port them by hand.\n');
  process.exit(1);
}
const edits = steps.filter(s => s.state === 'edit' || s.state === 'copy').length;
if (!edits) { console.log('\nNothing to do — the motion system is already ported.\n'); process.exit(0); }
if (!apply) { console.log(`\n${edits} change(s) ready. Re-run with --apply to write them.\n`); process.exit(0); }

if (steps.find(s => s.name === 'public/motion.css')?.state === 'copy') await copyFile(srcCss, dstCss);
if (idx !== null && steps.find(s => s.name === 'public/index.html')?.state === 'edit') await writeFile(idxPath, idx);
if (srv !== null && steps.some(s => s.name.startsWith('server.prisma.ts') && s.state === 'edit')) await writeFile(srvPath, srv);
if (appjs !== null && steps.some(s => s.name.startsWith('app.js') && s.state === 'edit')) await writeFile(appPath, appjs);

console.log(`\nDone — ${edits} change(s) written. Restart that app and open any loan page.\n`);
