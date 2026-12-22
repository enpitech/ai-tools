// Runs the build workflow with stand-in agents: what stops it, what does not, and in which order.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { KIT } from './helpers.mjs';

const source = fs.readFileSync(path.join(KIT, '..', 'workflows', 'factory-build.js'), 'utf8').replace('export const meta', 'const meta');
const AsyncFunction = (async () => {}).constructor;
const ARGS = { mode: 'build', openIssues: [], milestones: [{ id: 'M1', title: 'A', status: 'todo', criteria: ['M1-C1'] }, { id: 'M2', title: 'B', status: 'todo', criteria: ['M2-C1'] }] };

async function run(answers = {}, args = ARGS) {
  const calls = [];
  const agent = async (prompt, o) => {
    const kind = o.label.split(' ')[0].replace(/,$/, ''); // build, review, code, gate, finished, QA
    calls.push({ kind, label: o.label, prompt, model: o.model });
    const n = calls.filter((c) => c.kind === kind).length;
    const custom = answers[kind] && answers[kind](n, prompt, o.label);
    if (custom !== undefined) return custom;
    if (kind === 'build' || kind === 'finished') return { status: 'built', summary: '', gaps: [] };
    if (kind === 'gate') return { exitCode: 0, output: '' };
    if (kind === 'code') return { criteria: [], issues: [] };
    return { criteria: [...new Set(prompt.match(/M\d-C\d/g))].map((id) => ({ id, verdict: 'met', proof: 'x' })), issues: [] };
  };
  const parallel = (fns) => Promise.all(fns.map((f) => f()));
  const result = await new AsyncFunction('agent', 'parallel', 'phase', 'log', 'args', source)(agent, parallel, () => {}, () => {}, args);
  return { result, calls, count: (k) => calls.filter((c) => c.kind === k).length };
}
const issue = (weight, more = {}) => ({ criteria: [], issues: [{ text: `a ${weight}`, weight, ...more }] });

test('a clean run: each milestone is reviewed on Fable, then the whole feature is reviewed and tested', async () => {
  const { result, calls } = await run();
  assert.equal(result.finished, true);
  assert.deepEqual(calls.filter((c) => !['code'].includes(c.kind)).map((c) => c.kind), ['build', 'review', 'gate', 'build', 'review', 'gate', 'finished', 'review', 'QA']);
  assert.ok(calls.filter((c) => c.kind === 'review').every((c) => c.model === 'fable'));
});

test('notes do not start another round; they are recorded and returned', async () => {
  const { result, count, calls } = await run({ code: () => issue('note') });
  assert.equal(result.finished, true); assert.equal(count('build'), 2);
  assert.deepEqual(result.notes, [{ foundBy: 'code-review', criterion: undefined, text: 'a note' }], 'listed once');
  assert.match(calls.find((c) => c.kind === 'gate').prompt, /a note/);
});

test('a real problem is fixed and checked again, without a new search', async () => {
  const { result, count, calls } = await run({ code: (n) => (n === 1 ? issue('must') : undefined) });
  assert.equal(result.finished, true); assert.equal(count('build'), 3);
  assert.match(calls.filter((c) => c.kind === 'review')[1].prompt, /repeat review/);
  const tied = await run({ code: () => issue('note', { criterion: 'M1-C1' }) });
  assert.equal(tied.count('build'), 2, 'a remark about a confirmed criterion is still a note');
  const broken = await run({ review: (n) => (n === 1 ? { criteria: [{ id: 'M1-C1', verdict: 'not_met', proof: 'x' }], issues: [{ text: 'x', weight: 'note', criterion: 'M1-C1' }] } : undefined) });
  assert.equal(broken.count('build'), 3, 'a criterion that is not met always goes back');
});

test('it never passes with a missing verdict, a dead reviewer, or a failed gate', async () => {
  for (const answers of [{ review: () => ({ criteria: [], issues: [] }) }, { review: () => null }, { gate: () => ({ exitCode: 1, output: 'no' }) }, { QA: () => null }]) {
    const { result } = await run(answers);
    assert.equal(result.finished, false); assert.ok(result.reason);
  }
});

test('a small question does not stop the other milestones; it is asked before the final QA', async () => {
  const { result, count } = await run({ build: (n) => (n === 1 ? { status: 'built', summary: '', gaps: ['which colour?'] } : undefined) });
  assert.deepEqual([result.finished, result.questions, count('build'), count('QA')], [false, ['which colour?'], 2, 0]);
});

test('after a reviewer that did not finish, the next review is a full one', async () => {
  const { calls } = await run({ review: (n) => (n === 1 ? null : undefined), code: (n) => (n === 1 ? issue('must') : undefined) });
  assert.doesNotMatch(calls.filter((c) => c.kind === 'review')[1].prompt, /repeat review/);
  assert.match(calls.filter((c) => c.kind === 'code')[1].prompt, /repeat review/);
});

test('a part that was already built and reviewed is not built again, unless its gate fails', async () => {
  const args = structuredClone(ARGS); args.milestones[0].status = 'built';
  const { result, calls } = await run({}, args);
  assert.equal(result.finished, true);
  assert.deepEqual(calls.filter((c) => c.kind !== 'code').map((c) => c.label.slice(0, 8)).slice(0, 2), ['gate M1', 'build M2']);
  const missing = await run({ gate: (n) => (n === 1 ? { exitCode: 1, output: 'open' } : undefined) }, args);
  assert.equal(missing.count('build'), 2); assert.equal(missing.result.finished, true);
});
