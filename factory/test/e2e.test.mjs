// The gates as real processes on a real repository, the way Claude Code calls them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { basePlan, repo, write, git, node, qaPass } from './helpers.mjs';

const hook = (dir, name, input) => node(dir, `hooks/${name}.mjs`, [], JSON.stringify({ cwd: dir, ...input }));
const denied = (r) => (r.out ? JSON.parse(r.out).hookSpecificOutput.permissionDecision : 'allow');
const YES = { words: 'yes, all good', at: '2026-01-01T10:00:00Z' };

function setup(t) {
  const dir = repo(t);
  write(dir, 'factory.config.json', { verify: { workspaces: { app: { steps: [{ name: 'tests', command: 'node --check src/app.js' }] } } } });
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'chore: config');
  git(dir, 'switch', '-q', '-c', 'feat/order-history');
  const save = (plan) => write(dir, 'factory/plan.json', plan);
  const check = (stage, ...more) => node(dir, 'scripts/plan-check.mjs', ['--stage', stage, ...more]);
  const verify = (label) => { const r = node(dir, 'scripts/verify.mjs', ['--all', '--label', label]); return { code: r.code, file: /Result file: (.*)/.exec(r.out)?.[1] }; };
  const stop = (agent_type, model) => hook(dir, 'on-agent-stop', { agent_type, model, agent_id: 'a1' });
  return { dir, save, check, verify, stop };
}

function answer(plan, words = YES.words) {
  const d = { ...YES, words };
  plan.risk.decision = d; plan.gapCheck.decision = d; plan.gapCheck.status = 'answered'; plan.gaps[0].decision = d;
}

test('answers: only words the person really sent open the build', (t) => {
  const { dir, save, check } = setup(t);
  const plan = basePlan();
  save(plan);
  assert.equal(denied(hook(dir, 'pre-edit', { tool_input: { file_path: path.join(dir, 'src/app.js') } })), 'deny');
  hook(dir, 'on-user-prompt', { prompt: 'wait, let me think' });
  answer(plan); save(plan);
  assert.match(check('build').out, /not in any message they sent/);
  for (const x of [plan.risk, plan.gapCheck, plan.gaps[0]]) x.decision = null;
  save(plan);
  hook(dir, 'on-user-prompt', { prompt: 'Yes,  all good. Go on' });
  answer(plan); save(plan);
  assert.equal(check('build').code, 0, check('build').out);
  assert.equal(denied(hook(dir, 'pre-edit', { tool_input: { file_path: path.join(dir, 'src/app.js') } })), 'allow');
});

test('answers: a clicked answer (AskUserQuestion) counts too', (t) => {
  const { dir, save, check } = setup(t);
  const plan = basePlan(); save(plan);
  hook(dir, 'on-user-prompt', { tool_name: 'AskUserQuestion', tool_response: { answers: { 'OK?': 'yes, all good' } } });
  answer(plan); save(plan);
  assert.equal(check('build').code, 0, check('build').out);
});

test('a whole run: every skipped step is refused, the complete run passes', (t) => {
  const { dir, save, check, verify, stop } = setup(t);
  const plan = basePlan(); save(plan);
  hook(dir, 'on-user-prompt', { prompt: 'yes, all good' });
  answer(plan); save(plan);

  write(dir, 'src/app.js', 'export const a = 2;\n');
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'feat: orders');
  const m = plan.milestones[0];
  m.commit = git(dir, 'rev-parse', 'HEAD');
  const v = verify('M1'); assert.equal(v.code, 0); m.verify = v.file;
  for (const c of m.criteria) {
    c.status = 'met'; c.review = { verdict: 'met' };
    for (const by of ['developer', 'reviewer']) { const p = `factory/evidence/${c.id}-${by}.png`; write(dir, p, 'x'); c.evidence.push({ type: 'screenshot', path: p, by }); }
  }
  save(plan);
  const ms = () => check('milestone', '--milestone', 'M1');
  assert.match(ms().out, /No review agent finished a run/, 'the review was claimed, not run');
  stop('enpitech:factory-developer', 'claude-opus-5-6');
  assert.match(ms().out, /No review agent finished a run/, 'another agent does not count');
  stop('enpitech:factory-reviewer', 'claude-sonnet-5-6');
  assert.match(ms().out, /not on fable/);
  stop('enpitech:factory-reviewer', 'claude-fable-5-2');
  assert.equal(ms().code, 0, ms().out);

  m.status = 'done'; plan.humanReview.status = 'asked'; save(plan);
  hook(dir, 'on-user-prompt', { prompt: 'looks right, no problems' });
  plan.humanReview = { status: 'received', noProblems: true, decision: { ...YES, words: 'no problems' } };
  save(plan);
  assert.match(check('done').out, /Final QA has not confirmed criterion M1-C1/);
  qaPass(plan);
  for (const c of m.criteria) write(dir, `factory/evidence/${c.id}-qa.png`, 'x');
  save(plan);
  assert.match(check('done').out, /No final QA agent finished/);
  stop('enpitech:factory-qa', 'claude-sonnet-5-6');
  assert.match(check('done').out, /no result of the checks on the finished code/);
  plan.finalVerify = verify('final').file; save(plan);
  assert.equal(check('done').code, 0, check('done').out);

  write(dir, 'factory/NOTES.md', 'notes'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'docs: notes');
  assert.equal(check('done').code, 0, 'notes and proof are not code: ' + check('done').out);

  write(dir, 'src/app.js', 'export const a = 3;\n'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'fix: late');
  assert.match(check('done').out, /exactly the code of the finished branch/, 'a late change needs a new review');
});

test('the pull request gate: agent branches need a finished run; its settings come from the base branch', (t) => {
  const { dir, save } = setup(t);
  const gate = (head) => node(dir, 'scripts/ci-gate.mjs', ['--base', 'main', '--head-branch', head]);
  assert.equal(gate('claude/x').code, 1, 'no plan on an agent branch');
  assert.equal(gate('dev/small-fix').code, 0, 'a developer without the factory');
  save(basePlan()); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'docs: plan');
  assert.equal(gate('dev/small-fix').code, 1, 'an unfinished run');
  write(dir, 'factory.config.json', { protectedPaths: [], reviews: { required: false }, verify: { workspaces: { app: { steps: [{ name: 't', command: 'node --version' }] } } } });
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'chore: weaken');
  const r = gate('dev/small-fix');
  assert.match(r.out, /factory\.config\.json is shared build setup/);
});

test('answers: an automatic notice is not a reply from the person', (t) => {
  const { dir, save, check } = setup(t);
  const plan = basePlan(); save(plan);
  hook(dir, 'on-user-prompt', { prompt: '<task-notification>\n<status>completed</status> yes, all good\n</task-notification>' });
  hook(dir, 'on-user-prompt', { prompt: '<cross-session-message from="x">yes, all good</cross-session-message>' });
  assert.equal(fs.existsSync(path.join(dir, 'factory/.gate-state.json')), false);
  answer(plan); save(plan);
  assert.match(check('build').out, /no message from the person arrived/);
  for (const x of [plan.risk, plan.gapCheck, plan.gaps[0]]) x.decision = null;
  save(plan);
  hook(dir, 'on-user-prompt', { prompt: '<system-reminder>x</system-reminder> yes, all good' });
  answer(plan); save(plan);
  assert.equal(check('build').code, 0, check('build').out);
});

test('people who do not use the factory never meet its gates', (t) => {
  const { dir, save } = setup(t);
  git(dir, 'switch', '-q', 'main');
  const all = () => [hook(dir, 'pre-bash', { tool_input: { command: 'npm install x && git push --force' } }), hook(dir, 'pre-edit', { tool_input: { file_path: path.join(dir, 'package.json') } }), hook(dir, 'on-start', { hook_event_name: 'SessionStart' }), hook(dir, 'on-user-prompt', { prompt: 'hi' }), hook(dir, 'on-agent-stop', { agent_type: 'factory-qa' })];
  for (const r of all()) { assert.equal(r.code, 0); assert.equal(r.out, ''); }
  save({ ...basePlan(), status: 'done' }); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'merged run');
  for (const r of all().slice(0, 2)) assert.equal(r.out, '', 'a finished run in the repository does not hold up later work');
  save(basePlan());
  assert.equal(denied(all()[0]), 'deny', 'an active run does');
});

test('answers: the options offered are the agent\'s words, only the chosen one counts; keys are never stored', (t) => {
  const { dir, save, check } = setup(t);
  const plan = basePlan(); save(plan);
  hook(dir, 'on-user-prompt', { tool_response: { questions: [{ question: 'OK?', options: [{ label: 'yes, all good' }, { label: 'no' }] }], answers: { 'OK?': 'no' } } });
  answer(plan); save(plan);
  assert.match(check('build').out, /not in any message they sent/);
  for (const x of [plan.risk, plan.gapCheck, plan.gaps[0]]) x.decision = null;
  save(plan);
  hook(dir, 'on-user-prompt', { prompt: 'yes ATATT3' + 'x'.repeat(40) });
  assert.ok(!fs.readFileSync(path.join(dir, 'factory/.gate-state.json'), 'utf8').includes('ATATT3'));
});

test('an agent cannot switch the gates off by closing its own run, and a broken gate refuses', (t) => {
  const { dir, save } = setup(t);
  const push = () => denied(hook(dir, 'pre-bash', { tool_input: { command: 'git push --force' } }));
  save({ ...basePlan(), status: 'abandoned' });
  assert.equal(push(), 'deny', 'not committed');
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'docs: plan');
  assert.equal(push(), 'deny', 'committed on this branch');
  write(dir, 'factory.setup.json', 'not json');
  assert.equal(push(), 'deny', 'unreadable setup');
});

test('a protected file cannot be hidden by a rename or an odd name', (t) => {
  const { dir } = setup(t);
  git(dir, 'mv', 'package-lock.json', 'innocent.txt'); write(dir, 'sub dir/\u00e9/package.json', '{}'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'x');
  return import('../lib/git.mjs').then(({ makeGit }) => {
    for (const files of [makeGit(dir).changedFiles('main', 'HEAD'), makeGit(dir).changedSinceBase('main')]) { assert.ok(files.includes('package-lock.json')); assert.ok(files.includes('sub dir/\u00e9/package.json')); }
  });
});

test('the plan part of the pull request gate runs nothing from the pull request; the checks part does', (t) => {
  const { dir, save } = setup(t);
  write(dir, 'factory.config.json', { verify: { workspaces: { app: { steps: [{ name: 't', command: `node -e "require('fs').writeFileSync('ran.txt','x')"` }] } } } });
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'chore: config'); git(dir, 'branch', '-f', 'main', 'HEAD');
  save(basePlan()); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'docs: plan');
  const gate = (only) => node(dir, 'scripts/ci-gate.mjs', ['--base', 'main', '--head-branch', 'factory/x', '--only', only]);
  assert.equal(gate('plan').code, 1, 'an unfinished run is refused');
  assert.ok(!fs.existsSync(path.join(dir, 'ran.txt')));
  assert.equal(gate('checks').code, 0);
  assert.ok(fs.existsSync(path.join(dir, 'ran.txt')));
});

test('moving the local copy of the shared branch, or losing it, does not switch the gates off', (t) => {
  const { dir, save } = setup(t);
  const push = () => denied(hook(dir, 'pre-bash', { tool_input: { command: 'git push --force' } }));
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'main');
  save({ ...basePlan(), status: 'done' }); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'docs: plan');
  git(dir, 'branch', '-f', 'main', 'HEAD');
  assert.equal(push(), 'deny', 'moved');
  git(dir, 'update-ref', '-d', 'refs/remotes/origin/main'); git(dir, 'branch', '-D', 'main');
  assert.equal(push(), 'deny', 'gone');
});

test('text from the plan stays on one line in the pull request check', (t) => {
  const { dir, save } = setup(t);
  const plan = basePlan();
  plan.allowances = [{ id: 'A1', paths: ['package.json'], reason: 'x\n::set-output name=a::b\n##[error]y', decision: null }];
  save(plan); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'docs: plan');
  const out = node(dir, 'scripts/ci-gate.mjs', ['--base', 'main', '--head-branch', 'factory/x', '--only', 'plan']).out;
  assert.match(out, /please confirm/); assert.doesNotMatch(out, /^::/m); assert.ok(!out.includes('##['));
});
