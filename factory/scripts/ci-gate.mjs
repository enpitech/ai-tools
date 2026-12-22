#!/usr/bin/env node
// The last gate, run by the pull request check and not by the agent.
//   node ci-gate.mjs --base origin/main --head-branch <name> [--only plan|checks]
// "plan" runs nothing from the pull request. Run it in its own job, before anything is installed.
// 1. Reads the gate settings from the BASE branch, so a pull request cannot loosen its own gate.
// 2. Refuses an agent's branch that has no factory plan.
// 3. Runs the full "done" check on the plan, the proof and the recorded reviews.
// 4. Runs the repository's checks again, on a clean machine.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig, withDetectedChecks, projectDirFrom, specsDir, isInside, CONFIG_NAMES, DEFAULTS } from '../lib/config.mjs';
import { readPlan, readState, checkPlan } from '../lib/plan.mjs';
import { makeGit } from '../lib/git.mjs';
import { run as verify } from './verify.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const projectDir = projectDirFrom(arg('--project'));
const base = arg('--base', 'origin/main');
const headBranch = arg('--head-branch', '');
// Text from the pull request goes on one line and cannot pass for a command to the build server.
const line = (x) => String(x).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/##\[/g, '## [');
const fail = (m) => { console.log(`FACTORY GATE: REFUSED\n${m}`); process.exit(1); };

function fromBase(file) {
  try { return execFileSync('git', ['show', `${base}:${file}`], { cwd: projectDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
}
let config = structuredClone(DEFAULTS);
for (const name of CONFIG_NAMES) { const raw = fromBase(name); if (raw) { config = parseConfig(raw); break; } }
withDetectedChecks(config, projectDir);
config.baseBranch = base;

const git = makeGit(projectDir, [specsDir(config)]);
const changed = git.changedSinceBase(base);
if (!changed) fail(`Cannot compare with ${base}. The check needs the full history (fetch-depth: 0).`);
const usesFactory = changed.some((f) => isInside(f, specsDir(config)));
if (!usesFactory) {
  if (/^(claude|factory)\//.test(headBranch)) fail('This branch was made by an agent but carries no factory plan.');
  console.log('FACTORY GATE: not a factory run, nothing to check.');
  process.exit(0);
}

const read = readPlan(projectDir, config);
if (!read.exists) fail('The plan file is missing.');
if (read.error) fail(line(read.error));
const problems = arg('--only') === 'checks' ? [] : checkPlan(read.plan, 'done', { state: readState(projectDir, config), config, projectDir, git });

const only = arg('--only');
// What a developer must confirm: this file cannot prove who wrote these, only that they are written.
const p = read.plan;
const confirm = [...p.allowances.map((a) => `change to ${a.paths.join(', ')}: ${a.reason}`), ...p.milestones.flatMap((m) => [m.verifyWaiver && `checks skipped for ${m.id}: ${m.verifyWaiver.reason}`, ...m.criteria.map((c) => c.waiver && `left out, ${c.id}: ${c.waiver.reason}`)]), ...p.issues.map((i) => i.acceptance && `accepted unfixed, ${i.id}: ${i.text}`), ...p.issues.map((i) => i.status === 'noted' && `seen but not changed, ${i.id}: ${i.text}`)].filter(Boolean);
if (confirm.length) console.log(`FOR THE DEVELOPER WHO APPROVES THIS, please confirm:\n${confirm.map((x) => `- ${line(x)}`).join('\n')}`);

// The checks run into a separate folder, with the base branch's settings.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-gate-'));
const code = only === 'plan' ? 0 : await verify(['--all', '--label', 'ci', '--project', projectDir], console.log, { config, outDir: tmp });
if (code !== 0) problems.push({ where: 'checks', message: 'The repository\'s checks did not pass on a clean machine (see above).' });

if (problems.length) fail(problems.map((p, n) => line(`${n + 1}. [${p.where}] ${p.message}`)).join('\n'));
if (only === 'checks') { console.log('FACTORY GATE: the repository\'s checks PASSED.'); process.exit(0); }
console.log(`FACTORY GATE: PASSED. ${read.plan.milestones.flatMap((m) => m.criteria).length} criteria, each with a review, a QA verdict and proof.`);
process.exit(0);
