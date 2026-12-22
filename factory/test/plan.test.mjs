import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPlan, stampAsks, collectAsks, reviewReport } from '../lib/plan.mjs';
import { validate } from '../lib/schema.mjs';
import { basePlan, answered, prove, qaPass, config, DECIDED } from './helpers.mjs';

const projectDir = process.platform === 'win32' ? 'C:\\proj' : '/proj';
const present = () => ({ exists: true, size: 10 });
const opts = (state, extra = {}) => ({ state, config: config(), projectDir, fileInfo: present, ...extra });
const codes = (problems) => problems.map((p) => p.code);
const text = (problems) => problems.map((p) => p.message).join('\n');

test('schema checker: reports type, enum, required and unknown fields', () => {
  const schema = { type: 'object', required: ['a'], additionalProperties: false, properties: { a: { enum: ['x', 'y'] }, n: { type: ['string', 'null'] } } };
  assert.deepEqual(validate(schema, { a: 'x', n: null }), []);
  const errors = validate(schema, { a: 'z', n: 3, extra: 1 }).join('\n');
  assert.match(errors, /plan\.a: must be one of/);
  assert.match(errors, /plan\.n: must be string or null/);
  assert.match(errors, /"extra" is not a known field/);
  assert.match(validate(schema, {}).join('\n'), /"a" is missing/);
});

test('gate 1: a complete plan passes', () => {
  assert.deepEqual(checkPlan(basePlan(), 'plan', opts({ seen: {} })), []);
});

test('gate 1: a missing section is refused', () => {
  const plan = basePlan();
  delete plan.userStates;
  const problems = checkPlan(plan, 'plan', opts({ seen: {} }));
  assert.match(text(problems), /"userStates" is missing/);
});

test('gate 1: every user state needs a criterion; a data check needs an expected value', () => {
  const plan = basePlan();
  plan.userStates.push({ id: 'US3', userType: 'signed in', dataState: 'failed to load', sees: 'an error', design: 'link' });
  delete plan.milestones[0].criteria[1].expected;
  const problems = checkPlan(plan, 'plan', opts({ seen: {} }));
  assert.match(text(problems), /User state US3 .* has no criterion/);
  assert.match(text(problems), /M1-C2 checks a fact shown on screen/);
});

test('gate 1: duplicate ids are refused', () => {
  const plan = basePlan();
  plan.milestones[0].criteria[1].id = 'M1-C1';
  assert.ok(codes(checkPlan(plan, 'plan', opts({ seen: {} }))).includes('duplicate'));
});

test('build gate: refused while questions wait for the person', () => {
  const problems = checkPlan(basePlan(), 'build', opts({ seen: {} }));
  assert.deepEqual(codes(problems).sort(), ['gap', 'gap-check', 'risk']);
});

test('build gate: an answer the agent wrote itself (no message from the person) is refused', () => {
  const plan = basePlan();
  plan.risk.decision = plan.gapCheck.decision = plan.gaps[0].decision = DECIDED;
  const problems = checkPlan(plan, 'build', opts({ seen: {} }));
  assert.equal(problems.length, 3);
  assert.match(text(problems), /no message from the person arrived while it was open/);
});

test('build gate: passes once the person replied while the questions were open', async () => {
  const { plan, state } = await answered();
  assert.deepEqual(checkPlan(plan, 'build', opts(state)), []);
});

test('build gate: changing a question after the reply is refused', async () => {
  const { plan, state } = await answered();
  plan.gaps[0].question = 'Something else entirely?';
  assert.match(text(checkPlan(plan, 'build', opts(state))), /was changed after the person replied/);
});

test('build gate: a GAP row in the table needs an answered question that covers it', async () => {
  const base = basePlan();
  base.userStates[0].design = 'GAP';
  const { plan, state } = await answered(base);
  assert.match(text(checkPlan(plan, 'build', opts(state))), /US1 .* has no designed screen/);
  plan.gaps[0].userStateIds = ['US1'];
  assert.deepEqual(checkPlan(plan, 'build', opts(state)), []);
});

test('build gate: medium risk needs a named reviewer', async () => {
  const base = basePlan();
  base.risk.level = 'medium';
  const { plan, state } = await answered(base);
  assert.match(text(checkPlan(plan, 'build', opts(state))), /a developer must be named as the reviewer/);
});

test('build gate: a late gap scoped to M2 does not stop M1', async () => {
  const { plan, state } = await answered();
  plan.gaps.push({ id: 'G2', question: 'Late question?', affects: 'x', suggestedAnswer: 'y', milestones: ['M2'], decision: null });
  assert.deepEqual(checkPlan(plan, 'build', opts(state, { forMilestone: 'M1' })), []);
  assert.equal(checkPlan(plan, 'build', opts(state, { forMilestone: 'M2' })).length, 1);
});

test('stamping: only open questions are stamped, and the final review only when every milestone is done', () => {
  const plan = basePlan();
  plan.humanReview.status = 'asked';
  const { stamped } = stampAsks(plan, { seen: {} });
  assert.deepEqual(stamped.sort(), ['G1', 'GAPCHECK', 'RISK']);
  plan.milestones[0].status = 'done';
  assert.ok(stampAsks(plan, { seen: {} }).stamped.includes('REVIEW'));
  assert.ok(collectAsks(plan).every((a) => a.hash.length === 16));
});

test('done rule: a milestone marked done with no proof is refused', async () => {
  const { plan, state } = await answered();
  plan.milestones[0].status = 'done';
  const problems = checkPlan(plan, 'claims', opts(state));
  assert.ok(codes(problems).includes('verify'));
  assert.equal(problems.filter((p) => p.code === 'criterion').length, 2);
});

test('done rule: "met" without a proof file, or with a file that does not exist, is refused', async () => {
  const { plan, state } = await answered();
  prove(plan);
  plan.milestones[0].criteria[0].evidence = [];
  plan.milestones[0].verifyWaiver = null;
  const missing = () => ({ exists: false, size: 0 });
  const problems = checkPlan(plan, 'milestone', opts(state, { milestoneId: 'M1', fileInfo: missing }));
  assert.match(text(problems), /M1-C1 is marked met with no proof/);
  assert.match(text(problems), /M1-C2: the file ".*" does not exist/);
});

test('done rule: proof outside the evidence folder and empty files are refused', async () => {
  const { plan, state } = await answered();
  prove(plan);
  plan.milestones[0].criteria[0].evidence[0].path = 'src/app.js';
  const empty = () => ({ exists: true, size: 0 });
  const problems = checkPlan(plan, 'milestone', opts(state, { milestoneId: 'M1', fileInfo: empty }));
  assert.match(text(problems), /"src\/app.js" is not inside the evidence folder/);
  assert.match(text(problems), /is empty/);
});

test('done rule: a screen criterion needs a screenshot or recording', async () => {
  const { plan, state } = await answered();
  prove(plan);
  plan.milestones[0].criteria[0].evidence.forEach((e) => { e.type = 'log'; });
  assert.match(text(checkPlan(plan, 'milestone', opts(state, { milestoneId: 'M1' }))), /needs a screenshot or a recording/);
});

test('done rule: "built" needs developer proof; "done" also needs the reviewer', async () => {
  const { plan, state } = await answered();
  prove(plan, { review: false });
  plan.milestones[0].verifyWaiver = { reason: 'test', decision: null };
  const stateWithWaiver = stampAsks(plan, state, 'yes').state;
  plan.milestones[0].verifyWaiver.decision = DECIDED;
  plan.milestones[0].status = 'built';
  assert.deepEqual(checkPlan(plan, 'claims', opts(stateWithWaiver)), []);
  plan.milestones[0].status = 'done';
  const problems = checkPlan(plan, 'claims', opts(stateWithWaiver));
  assert.deepEqual([...new Set(codes(problems))], ['review']);
  plan.milestones[0].criteria.forEach((c) => { c.review = { verdict: 'met' }; });
  assert.match(text(checkPlan(plan, 'claims', opts(stateWithWaiver))), /all proof comes from the developer agent/);
});

async function provenDone() {
  const { plan, state } = await answered();
  prove(plan);
  plan.milestones[0].verifyWaiver = { reason: 'unit test: no real verify run', decision: null };
  const s = stampAsks(plan, state, 'yes').state;
  plan.milestones[0].verifyWaiver.decision = DECIDED;
  plan.milestones[0].status = 'done';
  return { plan, state: s };
}

test('done rule: an open issue blocks; fixed needs proof; accepted needs the person', async () => {
  const { plan, state } = await provenDone();
  assert.deepEqual(checkPlan(plan, 'claims', opts(state)), []);
  plan.issues.push({ id: 'I1', foundBy: 'reviewer', milestone: 'M1', criterion: 'M1-C1', text: 'Wrong picture', status: 'open', attempts: 3 });
  assert.match(text(checkPlan(plan, 'claims', opts(state))), /I1 is still open.*tried 3 times/);
  plan.issues[0].status = 'fixed';
  assert.match(text(checkPlan(plan, 'claims', opts(state))), /fixed with no proof/);
  plan.issues[0].evidence = ['factory/evidence/I1-fix.png'];
  assert.deepEqual(checkPlan(plan, 'claims', opts(state)), []);
  plan.issues[0].status = 'accepted';
  assert.match(text(checkPlan(plan, 'claims', opts(state))), /only the person can accept/);
  plan.issues[0].acceptance = { reason: 'minor', decision: DECIDED };
  assert.match(text(checkPlan(plan, 'claims', opts(state))), /no message from the person arrived/);
});

test('done rule: a criterion can be left out only by the person', async () => {
  const { plan, state } = await provenDone();
  const c = plan.milestones[0].criteria[0];
  c.status = 'waived'; c.evidence = []; c.review = null;
  assert.match(text(checkPlan(plan, 'claims', opts(state))), /marked "waived" but has no waiver/);
  c.waiver = { reason: 'not needed this round', decision: null };
  const s2 = stampAsks(plan, state, 'yes').state;
  c.waiver.decision = DECIDED;
  assert.deepEqual(checkPlan(plan, 'claims', opts(s2)), []);
});

test('run done: needs the person\'s one list; passes when it is handled', async () => {
  const { plan, state } = await provenDone();
  assert.deepEqual(codes(checkPlan(plan, 'done', opts(state))), ['review-list', 'qa', 'qa']);
  qaPass(plan);
  const problems = checkPlan(plan, 'done', opts(state));
  assert.deepEqual(codes(problems), ['review-list']);
  plan.humanReview.status = 'asked';
  const s2 = stampAsks(plan, state, 'Hi! 1. The title is cut off').state; // the person's list arrives
  plan.humanReview = { status: 'received', noProblems: false, decision: { words: '1. the title is cut off', at: 'now' } };
  assert.match(text(checkPlan(plan, 'done', opts(s2))), /none of its points is recorded as an issue/);
  plan.issues.push({ id: 'I1', foundBy: 'person', milestone: 'M1', criterion: 'M1-C1', text: 'The title is cut off', status: 'open' });
  assert.match(text(checkPlan(plan, 'done', opts(s2))), /I1 is still open/);
  plan.issues[0].status = 'fixed';
  plan.issues[0].evidence = ['factory/evidence/I1-fix.png'];
  assert.deepEqual(checkPlan(plan, 'done', opts(s2)), []);
  plan.status = 'done';
  assert.deepEqual(checkPlan(plan, 'claims', opts(s2)), []);
});

test('run done: status "done" in the file is checked like --stage done', async () => {
  const { plan, state } = await answered();
  plan.status = 'done';
  const problems = checkPlan(plan, 'claims', opts(state));
  assert.ok(codes(problems).includes('done'));
  assert.ok(codes(problems).includes('review-list'));
});

test('protected files changed in the milestone commit need a decided allowance', async () => {
  const { plan, state } = await provenDone();
  state.runs = [{ role: 'reviewer', model: 'claude-fable-5-2', tree: 't' }];
  plan.milestones[0].commit = 'abc';
  const git = { changedFiles: () => ['src/a.ts', 'apps/web/package-lock.json'], changedSinceBase: () => [], treeOfCommit: () => 't' };
  assert.match(text(checkPlan(plan, 'claims', opts(state, { git }))), /apps\/web\/package-lock.json is shared build setup/);
  plan.allowances.push({ id: 'A1', paths: ['package-lock.json'], reason: 'new package', decision: null });
  const s2 = stampAsks(plan, state, 'yes').state;
  plan.allowances[0].decision = DECIDED;
  assert.deepEqual(checkPlan(plan, 'claims', opts(s2, { git })), []);
});

test('review report: counts what slipped past the review and what the plan missed', async () => {
  const { plan } = await provenDone();
  plan.issues = [
    { id: 'I1', foundBy: 'reviewer', milestone: 'M1', criterion: 'M1-C1', text: 'a', status: 'fixed' },
    { id: 'I2', foundBy: 'person', milestone: 'M1', criterion: 'M1-C2', text: 'b', status: 'open' },
    { id: 'I3', foundBy: 'person', milestone: null, criterion: null, text: 'c', status: 'open' },
    { id: 'I4', foundBy: 'qa', milestone: 'M1', criterion: 'M1-C1', text: 'd', status: 'open' },
  ];
  const r = reviewReport(plan);
  assert.equal(r.reviewEscapes.length, 2);
  assert.equal(r.planMisses.length, 1);
  assert.equal(r.reviewCatchRate, 25);
  assert.equal(r.foundBy.person, 2);
});

test('platforms: the plan says where the feature is used, and each platform is really checked there', async () => {
  const at = (platforms, set = []) => { const p = basePlan(); if (platforms) p.feature.platforms = platforms; else delete p.feature.platforms; set.forEach((x, i) => { if (x) p.milestones[0].criteria[i].platform = x; }); return text(checkPlan(p, 'plan', opts({ seen: {} }))); };
  assert.equal(at(['web']), ''); assert.equal(at(['android']), ''); assert.equal(at(['web', 'android'], ['web', 'android']), '');
  assert.match(at(undefined), /does not say where the feature is used/);
  assert.match(at(['web', 'android'], ['web']), /for android, but no criterion/);
  assert.match(at(['web', 'android'], [undefined, 'android']), /must say which platform/);
  assert.match(at(['web'], ['ios']), /which feature.platforms does not list/);
});

test('a phone criterion needs a picture or recording from QA; a log is not enough', async () => {
  const { plan, state } = await provenDone();
  plan.feature.platforms = ['android']; qaPass(plan);
  const c = plan.milestones[0].criteria[1];
  const as = (type) => { for (const e of c.evidence) if (e.by === 'qa') e.type = type; return text(checkPlan(plan, 'done', opts(state))); };
  assert.match(as('log'), /M1-C2 is about a phone/);
  assert.doesNotMatch(as('video'), /M1-C2 is about a phone/);
});

test('a note does not hold up the work, but a criterion or the person\'s own point cannot be made a note', async () => {
  const { plan, state } = await provenDone();
  const as = (more) => { plan.issues = [{ id: 'I1', foundBy: 'code-review', milestone: 'M1', text: 'an older problem elsewhere', status: 'noted', weight: 'note', ...more }]; return checkPlan(plan, 'done', opts(state)).filter((p) => p.where === 'I1').length; };
  assert.equal(as({}), 0); assert.equal(as({ criterion: 'M1-C1' }), 0, 'the reviewer confirmed it'); assert.equal(as({ foundBy: 'person' }) > 0, true);
  assert.equal(as({ status: 'open' }) > 0, true); assert.equal(as({ weight: 'must' }) > 0, true); assert.equal((plan.issues = [{ id: 'I1', foundBy: 'code-review', text: 'x', status: 'noted' }], checkPlan(plan, 'done', opts(state)).some((p) => p.where === 'I1')), true, 'no weight counts as a must'); assert.equal(as({ attempts: 1 }), 0);
  plan.milestones[0].criteria[0].review.verdict = 'not_met'; assert.equal(as({ criterion: 'M1-C1' }) > 0, true);
});
