#!/usr/bin/env node
// Checks the plan file. Exit code: 0 = passes, 1 = refused (problems listed), 2 = could not run.
//
//   node plan-check.mjs                      check everything the plan file claims
//   node plan-check.mjs --stage plan         gate 1: the plan has every required part
//   node plan-check.mjs --stage build        may developer agents start? (questions answered)
//   node plan-check.mjs --stage milestone --milestone M2    may M2 be marked done?
//   node plan-check.mjs --stage done         may the run be called done?
//   node plan-check.mjs --report             how well did the review do (counts)
//   node plan-check.mjs --args build|fix     print the list the build workflow must be given
//   node plan-check.mjs --sheet              write the picture sheet for the person
// Options: --project <dir>  --json
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, projectDirFrom, specsDir } from '../lib/config.mjs';
import { readPlan, readState, checkPlan, reviewReport } from '../lib/plan.mjs';
import { makeGit } from '../lib/git.mjs';
import { workflowArgs } from '../lib/rules.mjs';
import { isMain } from '../lib/main.mjs';

export function parseArgs(argv) {
  const a = { stage: 'claims', json: false, report: false, sheet: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--stage') a.stage = argv[++i];
    else if (k === '--args') a.args = argv[++i];
    else if (k === '--milestone') a.milestone = argv[++i];
    else if (k === '--project') a.project = argv[++i];
    else if (k === '--json') a.json = true;
    else if (k === '--report') a.report = true;
    else if (k === '--sheet') a.sheet = true;
    else a.unknown = k;
  }
  return a;
}

export function run(argv, out = console.log) {
  const args = parseArgs(argv);
  if (args.unknown) { out(`Unknown option ${args.unknown}`); return 2; }
  if (!['plan', 'build', 'claims', 'milestone', 'done'].includes(args.stage)) { out(`Unknown stage "${args.stage}". Use plan, build, milestone or done.`); return 2; }
  if (args.stage === 'milestone' && !args.milestone) { out('Say which milestone: --stage milestone --milestone M1'); return 2; }

  const projectDir = projectDirFrom(args.project);
  const { config, error: configError } = loadConfig(projectDir);
  if (configError) { out(configError); return 2; }
  const read = readPlan(projectDir, config);
  if (!read.exists) { out(`PLAN CHECK: REFUSED\nThere is no plan file yet (${config.planFile}). Write the plan first.`); return 1; }
  if (read.error) { out(`PLAN CHECK: REFUSED\n${read.error}`); return 1; }

  if (args.args) { out(JSON.stringify(workflowArgs(read.plan, args.args))); return 0; }
  if (args.report) { out(args.json ? JSON.stringify(reviewReport(read.plan), null, 2) : reportText(reviewReport(read.plan))); return 0; }
  if (args.sheet) {
    const file = path.resolve(projectDir, config.evidenceDir, 'review.html');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, sheetHtml(read.plan, projectDir, path.dirname(file)));
    out(`Picture sheet written: ${file}`);
    return 0;
  }

  const git = makeGit(projectDir, [specsDir(config)]);
  const problems = checkPlan(read.plan, args.stage, {
    state: readState(projectDir, config), config, projectDir,
    git: git.isRepo() ? git : null, milestoneId: args.milestone,
  });
  const label = args.stage === 'milestone' ? `milestone ${args.milestone}` : args.stage === 'claims' ? 'what the plan claims' : args.stage;
  if (args.json) out(JSON.stringify({ stage: args.stage, ok: problems.length === 0, problems }, null, 2));
  else if (!problems.length) out(`PLAN CHECK (${label}): PASSED`);
  else {
    out(`PLAN CHECK (${label}): REFUSED, ${problems.length} problem${problems.length === 1 ? '' : 's'}`);
    problems.forEach((p, n) => out(`${String(n + 1).padStart(2)}. [${p.where}] ${p.message}`));
  }
  return problems.length ? 1 : 0;
}

function reportText(r) {
  const lines = [
    'REVIEW REPORT (the result against the request)',
    `Criteria in the plan: ${r.criteria}`,
    `Problems found by: developer ${r.foundBy.developer}, reviewer ${r.foundBy.reviewer}, code review ${r.foundBy.codeReview}, final QA ${r.foundBy.qa}, the person ${r.foundBy.person}`,
    `Caught by the review before QA or the person saw them: ${r.reviewCatchRate == null ? 'no problems recorded' : r.reviewCatchRate + '%'}`,
    `Slipped past the review (it said "met", later found broken): ${r.reviewEscapes.length}`,
    ...r.reviewEscapes.map((e) => `  - ${e.issue} on ${e.criterion}, found by ${e.foundBy}: ${e.text}`),
    `Not covered by any criterion (a hole in the plan): ${r.planMisses.length}`,
    ...r.planMisses.map((e) => `  - ${e.issue}, found by ${e.foundBy}: ${e.text}`),
  ];
  return lines.join('\n');
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** One page the person can open in a browser: every criterion with its picture. No code. */
export function sheetHtml(plan, projectDir, sheetDir) {
  const href = (p) => esc(path.relative(sheetDir, path.resolve(projectDir, p)).split(path.sep).join('/'));
  const rows = [];
  for (const m of plan.milestones || []) {
    rows.push(`<h2>${esc(m.id)} · ${esc(m.title)} <small>(${esc(m.status)})</small></h2>`);
    for (const c of m.criteria || []) {
      const proof = (c.evidence || []).map((e) => (e.type === 'screenshot'
        ? `<figure><img src="${href(e.path)}" alt=""><figcaption>${esc(e.note || e.path)}</figcaption></figure>`
        : e.type === 'video' ? `<figure><video controls src="${href(e.path)}"></video><figcaption>${esc(e.note || e.path)}</figcaption></figure>`
        : `<p><a href="${href(e.path)}">${esc(e.type)}: ${esc(e.note || e.path)}</a></p>`)).join('');
      rows.push(`<section><h3>${esc(c.id)} · ${esc(c.text)} <small>${esc(c.status)}</small></h3>${c.expected ? `<p>Expected: <b>${esc(c.expected)}</b></p>` : ''}${proof || '<p><b>No proof yet.</b></p>'}</section>`);
    }
  }
  return `<!doctype html><meta charset="utf-8"><title>${esc(plan.feature?.title)}: what was built</title>
<style>body{font:18px/1.5 system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem}img,video{max-width:100%;max-height:900px;border:1px solid #ccc}section{border-top:1px solid #ddd;padding:1rem 0}small{color:#666;font-weight:normal}blockquote{border-left:4px solid #ccc;margin:0;padding-left:1rem}</style>
<h1>${esc(plan.feature?.title)}</h1><p>You asked for:</p><blockquote>${esc(plan.feature?.request)}</blockquote>
<p>Look at each picture. Write down everything that is wrong or missing, then send it as one list.</p>
${rows.join('\n')}`;
}

if (isMain(import.meta.url)) process.exit(run(process.argv.slice(2)));
