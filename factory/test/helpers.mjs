import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DEFAULTS } from '../lib/config.mjs';

export const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const config = () => structuredClone(DEFAULTS);

export function tmpDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'factory-kit-test-')));
  if (t) t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function write(dir, rel, content) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  return file;
}

// git for tests: an empty throwaway global config and an explicit identity; nothing on the machine is touched.
export function gitEnv(dir) {
  const empty = path.join(dir, '..', path.basename(dir) + '.gitconfig');
  if (!fs.existsSync(empty)) fs.writeFileSync(empty, '');
  return {
    ...process.env, GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
  };
}
export function git(dir, ...args) {
  return execFileSync('git', args, { cwd: dir, env: gitEnv(dir), encoding: 'utf8' }).trim();
}
export function repo(t, branch = 'main') {
  const dir = tmpDir(t);
  t.after(() => fs.rmSync(path.join(dir, '..', path.basename(dir) + '.gitconfig'), { force: true }));
  git(dir, 'init', '-q', '-b', branch);
  write(dir, '.gitignore', '.claude/\nnode_modules/\n');
  write(dir, 'src/app.js', 'export const a = 1;\n');
  write(dir, 'package-lock.json', '{}\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'chore: start');
  return dir;
}

export function node(dir, script, args = [], input) {
  const r = spawnSync(process.execPath, [path.join(KIT, script), ...args], {
    cwd: dir, env: { ...gitEnv(dir), CLAUDE_PROJECT_DIR: dir }, encoding: 'utf8', input,
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const DECISION = { words: 'yes', at: '2026-01-01T10:00:00Z' };

/** A plan that passes gate 1 and has nothing decided yet. */
export function basePlan() {
  return {
    schemaVersion: 1,
    status: 'active',
    feature: { title: 'Order history', request: 'Show each customer their past orders.', design: ['https://example.invalid/design'], branch: 'feat/order-history', platforms: ['web'] },
    risk: { level: 'low', reason: 'New screen only; no shared code.', reviewer: null, decision: null },
    gapCheck: { status: 'asked', checked: 'User types, data states, every fact on screen.', decision: null },
    userStates: [
      { id: 'US1', userType: 'signed in', dataState: 'no items', sees: 'an empty state', design: 'https://example.invalid/design#empty' },
      { id: 'US2', userType: 'signed in', dataState: 'many items', sees: 'the list', design: 'https://example.invalid/design#many' },
    ],
    gaps: [{ id: 'G1', question: 'What does a signed-out visitor see?', affects: 'visitors', suggestedAnswer: 'The sign-in screen.', decision: null }],
    milestones: [{
      id: 'M1', title: 'Order list', status: 'todo', commit: null, verify: null,
      criteria: [
        { id: 'M1-C1', text: 'The empty state shows for a user with no items', kind: 'screen', userStateIds: ['US1'], status: 'unchecked', evidence: [], review: null },
        { id: 'M1-C2', text: 'The count of items matches the source', kind: 'data', userStateIds: ['US2'], expected: '12 items for the test user', source: 'the orders API response for the test user', status: 'unchecked', evidence: [], review: null },
      ],
    }],
    issues: [],
    allowances: [],
    humanReview: { status: 'not_asked', noProblems: false, decision: null },
  };
}

/** Same plan with the person's replies recorded, plus the matching gate state. */
export async function answered(plan = basePlan()) {
  const { stampAsks } = await import('../lib/plan.mjs');
  const { state } = stampAsks(plan, { seen: {} }, 'yes', '2026-01-01T10:00:00Z');
  plan.risk.decision = { ...DECISION };
  plan.gapCheck.status = 'answered';
  plan.gapCheck.decision = { ...DECISION };
  for (const g of plan.gaps) g.decision = { ...DECISION };
  return { plan, state };
}

/** Marks M1 as proven. `files` collects the evidence files the plan now points at. */
export function prove(plan, { review = true } = {}) {
  const files = ['factory/evidence/M1-C1.png', 'factory/evidence/M1-C1-review.png', 'factory/evidence/M1-C2.log', 'factory/evidence/M1-C2-review.log'];
  const [c1, c2] = plan.milestones[0].criteria;
  c1.status = 'met';
  c1.evidence = [{ type: 'screenshot', path: files[0], by: 'developer' }];
  c2.status = 'met';
  c2.evidence = [{ type: 'log', path: files[2], by: 'developer' }];
  if (review) {
    c1.evidence.push({ type: 'screenshot', path: files[1], by: 'reviewer' });
    c2.evidence.push({ type: 'log', path: files[3], by: 'reviewer' });
    c1.review = { verdict: 'met' };
    c2.review = { verdict: 'met' };
  }
  return files;
}
/** Final QA's verdict and proof on every criterion. */
export function qaPass(plan) {
  for (const c of plan.milestones.flatMap((m) => m.criteria)) {
    c.qa = { verdict: 'met' };
    c.evidence.push({ type: 'screenshot', path: `factory/evidence/${c.id}-qa.png`, by: 'qa' });
  }
}
export const DECIDED = DECISION;
