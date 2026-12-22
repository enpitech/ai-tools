#!/usr/bin/env node
// Opens the pull request on Bitbucket, only when the run passes the done check.
//   node open-pr.mjs --title "..." --body-file <file>
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { buildCtx } from '../lib/hook.mjs';
import { currentBranch, makeGit } from '../lib/git.mjs';
import { readSetup, apiUrl } from '../lib/setup.mjs';

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const stop = (m) => { console.log(`PULL REQUEST: NOT OPENED\n${m}`); process.exit(1); };
const s = readSetup(process.env.CLAUDE_PROJECT_DIR || process.cwd());
if (!s) stop('This repository is not set up for Bitbucket; use the normal pull request command.');
const ctx = buildCtx({});
const problems = ctx.doneProblems();
if (problems.length) stop(problems.map((p) => `- ${p.message}`).join('\n'));
const branch = currentBranch(s.productDir);
if (!/^factory\//.test(branch || '')) stop('The branch name must start with factory/.');
const git = makeGit(s.productDir);
if (git.resolve(`origin/${branch}`) !== git.head()) stop('Publish the branch first: git push -u origin HEAD.');
const body = { title: arg('--title') || ctx.planRead.plan.feature.title, description: arg('--body-file') ? fs.readFileSync(arg('--body-file'), 'utf8') : '', source: { branch: { name: branch } }, destination: { branch: { name: s.baseBranch } }, close_source_branch: false };
const out = execFileSync('curl', ['-sS', '-m', '60', '-X', 'POST', '-H', 'Content-Type: application/json', '--data-binary', '@-', apiUrl(s, '/pullrequests')], { input: JSON.stringify(body), encoding: 'utf8' });
let link = null; try { link = JSON.parse(out).links.html.href; } catch { /* below */ }
if (!link) stop(`Bitbucket answered: ${out.slice(0, 500)}`);
console.log(`PULL REQUEST: OPENED\n${link}`);
