// The plan file's rules. Pure logic: file and git access are passed in, so it can be tested.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from './schema.mjs';
import { relPath, isInside, matchesAny } from './config.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SCHEMA = JSON.parse(fs.readFileSync(path.join(here, '..', 'plan.schema.json'), 'utf8'));

// ---- reading ---------------------------------------------------------------

export function readPlan(projectDir, config) {
  const file = path.resolve(projectDir, config.planFile);
  if (!fs.existsSync(file)) return { exists: false, plan: null, error: null, file };
  try {
    const plan = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
    if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('it is not an object');
    return { exists: true, plan, error: null, file };
  } catch (e) {
    return { exists: true, plan: null, error: `The plan file cannot be read (${e.message}). Fix the JSON in ${config.planFile}.`, file };
  }
}

export function readState(projectDir, config) {
  const file = path.resolve(projectDir, config.stateFile);
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { seen: {}, messages: [], runs: [], ...s };
  } catch { return { seen: {}, messages: [], runs: [] }; }
}

export function writeState(projectDir, config, state) {
  const file = path.resolve(projectDir, config.stateFile);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state, null, 2) + '\n');
}

// ---- things only the person can decide ("asks") -----------------------------

function hash(...parts) {
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}
const arr = (v) => (Array.isArray(v) ? v : []);
const allCriteria = (plan) => arr(plan.milestones).flatMap((m) => arr(m && m.criteria).map((c) => ({ m, c })));

/**
 * Every question in the plan that needs the person. `hash` covers the question's own text, so the
 * question cannot be swapped after the person replied. `open` = written down and not yet decided.
 */
export function collectAsks(plan) {
  const asks = [];
  const add = (id, label, holder, h, eligible = true) => {
    if (!holder) return;
    asks.push({ id, label, hash: h, decision: holder.decision ?? null, open: eligible && holder.decision == null });
  };
  const allDone = arr(plan.milestones).length > 0 && arr(plan.milestones).every((m) => m && m.status === 'done');
  if (plan.risk) add('RISK', 'the risk level', plan.risk, hash(plan.risk.level, plan.risk.reason, plan.risk.reviewer ?? null));
  if (plan.gapCheck) {
    // Rows may be added to the table after the person replied (their answers often add some).
    add('GAPCHECK', 'the user-state table and the gap check', plan.gapCheck, hash('gapcheck'), plan.gapCheck.status !== 'not_run');
  }
  for (const g of arr(plan.gaps)) if (g) add(g.id, `question ${g.id}`, g, hash(g.question, g.suggestedAnswer));
  for (const a of arr(plan.allowances)) if (a) add(a.id, `permission ${a.id} to change ${arr(a.paths).join(', ')}`, a, hash(a.paths, a.reason));
  for (const m of arr(plan.milestones)) if (m && m.verifyWaiver) add(`VW:${m.id}`, `skipping the checks for ${m.id}`, m.verifyWaiver, hash(m.id, m.verifyWaiver.reason));
  for (const { c } of allCriteria(plan)) if (c && c.waiver) add(`W:${c.id}`, `leaving out ${c.id}`, c.waiver, hash(c.id, c.text, c.waiver.reason));
  for (const i of arr(plan.issues)) if (i && i.acceptance) add(`ACC:${i.id}`, `accepting problem ${i.id} unfixed`, i.acceptance, hash(i.id, i.text, i.acceptance.reason));
  if (plan.humanReview) add('REVIEW', 'the final review', plan.humanReview, hash('review'), plan.humanReview.status !== 'not_asked' && allDone);
  return asks;
}

/**
 * Only what the person wrote. Claude Code also delivers its own notices (a background job finished,
 * a message from another session) as if they were prompts; those never count as an answer.
 */
export function humanWords(prompt) {
  let s = String(prompt || '');
  for (const tag of ['task-notification', 'system-reminder', 'cross-session-message', 'local-command-stdout', 'local-command-caveat', 'command-name', 'command-message']) {
    s = s.replace(new RegExp(`<${tag}\\b[\\s\\S]*?(</${tag}>|$)`, 'g'), ' ');
  }
  return s.trim();
}

/** Called when a message from the person arrives: remembers which questions were open at that moment. */
export function stampAsks(plan, state, words = '', now = new Date().toISOString()) {
  const next = { ...state, seen: { ...(state.seen || {}) }, messages: [...arr(state.messages)] };
  const stamped = [];
  for (const ask of collectAsks(plan)) {
    if (!ask.open) continue;
    const before = next.seen[ask.id];
    next.seen[ask.id] = { hash: ask.hash, at: now, first: before && before.hash === ask.hash ? firstSeen(before) : now };
    stamped.push(ask.id);
  }
  if (stamped.length) next.messages.push({ at: now, text: String(words) }); // kept only when it can be an answer
  return { state: next, stamped };
}

/** null when properly decided; otherwise the reason, in plain words. */
export function askProblem(ask, state) {
  if (ask.decision == null) return `${cap(ask.label)} is waiting for the person's reply.`;
  const seen = state && state.seen && state.seen[ask.id];
  if (!seen) return `${cap(ask.label)} has a reply written in the plan, but no message from the person arrived while it was open. Clear the reply, ask the person, and wait.`;
  if (seen.hash !== ask.hash) return `${cap(ask.label)} was changed after the person replied. Clear the reply and ask the person again.`;
  const quote = squash(ask.decision.words);
  const said = arr(state.messages).some((m) => m.at >= firstSeen(seen) && squash(m.text).includes(quote));
  if (!quote || !said) return `${cap(ask.label)}: the words written as the person's reply ("${ask.decision.words}") are not in any message they sent. Quote their exact words, or ask again.`;
  return null;
}
const squash = (s) => String(s || '').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, ' ').trim();
const firstSeen = (seen) => seen.first || seen.at;

/** Called when a review or QA agent finishes: which agent, which model, on exactly which code. */
export function recordRun(state, run) {
  return { ...state, runs: [...arr(state.runs), run] };
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** Path patterns the person has allowed to change. */
export function allowedPaths(plan, state) {
  const asks = new Map(collectAsks(plan).map((a) => [a.id, a]));
  return arr(plan.allowances).filter((a) => a && asks.has(a.id) && !askProblem(asks.get(a.id), state)).flatMap((a) => arr(a.paths));
}

// ---- the checks ------------------------------------------------------------

/**
 * @param stage 'plan' | 'build' | 'claims' | 'milestone' | 'done'
 * @param opts { state, config, projectDir, git?, milestoneId?, forMilestone?, fileInfo? }
 * @returns [{ code, where, message }]  (empty = passes)
 */
export function checkPlan(plan, stage, opts) {
  const problems = [];
  const say = (code, where, message) => problems.push({ code, where, message });
  const { state = { seen: {} }, config, projectDir, git = null } = opts;
  const fileInfo = opts.fileInfo || defaultFileInfo;

  // 1. Shape.
  const schemaErrors = validate(SCHEMA, plan);
  if (schemaErrors.length) {
    for (const e of schemaErrors.slice(0, 25)) say('format', 'plan', e);
    if (schemaErrors.length > 25) say('format', 'plan', `...and ${schemaErrors.length - 25} more format problems.`);
    return problems; // nothing below is safe on a malformed file
  }

  const asks = new Map(collectAsks(plan).map((a) => [a.id, a]));
  const undecided = (id) => { const a = asks.get(id); return a ? askProblem(a, state) : `${id} is missing.`; };

  // 2. Structure of the plan (gate 1).
  const ids = new Map();
  const seenId = (id, what) => { if (ids.has(id)) say('duplicate', id, `The id ${id} is used twice (${ids.get(id)} and ${what}).`); else ids.set(id, what); };
  plan.userStates.forEach((u) => seenId(u.id, 'user state'));
  plan.gaps.forEach((g) => seenId(g.id, 'gap'));
  plan.milestones.forEach((m) => { seenId(m.id, 'milestone'); m.criteria.forEach((c) => seenId(c.id, 'criterion')); });
  plan.issues.forEach((i) => seenId(i.id, 'issue'));
  plan.allowances.forEach((a) => seenId(a.id, 'allowance'));

  const stateIds = new Set(plan.userStates.map((u) => u.id));
  const covered = new Set();
  for (const { m, c } of allCriteria(plan)) {
    if (!c.id.startsWith(m.id + '-')) say('structure', c.id, `Criterion ${c.id} sits under milestone ${m.id}; its id must start with ${m.id}-.`);
    for (const u of arr(c.userStateIds)) { if (stateIds.has(u)) covered.add(u); else say('structure', c.id, `Criterion ${c.id} points at user state ${u}, which is not in the table.`); }
    if (c.kind === 'data' && !(nonEmpty(c.expected) && nonEmpty(c.source))) {
      say('structure', c.id, `Criterion ${c.id} checks a fact shown on screen, so it needs "expected" (the value for one real example) and "source" (where that value was worked out from, not our own code).`);
    }
  }
  const platforms = arr(plan.feature.platforms);
  if (!platforms.length) say('structure', 'feature', 'The plan does not say where the feature is used. Fill feature.platforms (web, android, ios, other).');
  for (const { c } of allCriteria(plan)) {
    if (c.platform && !platforms.includes(c.platform)) say('structure', c.id, `Criterion ${c.id} is for ${c.platform}, which feature.platforms does not list.`);
    if (!c.platform && platforms.length > 1 && c.kind === 'screen') say('structure', c.id, `Criterion ${c.id} must say which platform it is for (${platforms.join(', ')}). A screen on two platforms is two criteria.`);
  }
  for (const p of platforms) {
    if (platforms.length > 1 && !allCriteria(plan).some(({ c }) => c.platform === p)) say('structure', 'feature', `The feature is for ${p}, but no criterion is checked there.`);
  }
  for (const u of plan.userStates) {
    if (!covered.has(u.id)) say('structure', u.id, `User state ${u.id} (${u.userType}, ${u.dataState}) has no criterion. Every row of the table needs at least one.`);
  }
  for (const i of plan.issues) {
    if (i.milestone && !ids.has(i.milestone)) say('structure', i.id, `Issue ${i.id} names milestone ${i.milestone}, which does not exist.`);
    if (i.criterion && !ids.has(i.criterion)) say('structure', i.id, `Issue ${i.id} names criterion ${i.criterion}, which does not exist.`);
  }
  if (stage === 'plan') return problems;

  // 3. The build gate: nothing is built before the person answered.
  const started = plan.milestones.some((m) => ['in_progress', 'built', 'done'].includes(m.status));
  if (stage !== 'claims' || started || plan.status === 'done') {
    if (plan.gapCheck.status === 'not_run') say('gap-check', 'GAPCHECK', 'The gap check has not been run yet.');
    else { const p = undecided('GAPCHECK'); if (p) say('gap-check', 'GAPCHECK', p); }
    { const p = undecided('RISK'); if (p) say('risk', 'RISK', p); }
    if (plan.risk.level !== 'low' && !nonEmpty(plan.risk.reviewer)) {
      say('risk', 'RISK', `The risk level is ${plan.risk.level}, so a developer must be named as the reviewer before any code is written.`);
    }
    for (const g of plan.gaps) {
      // A gap found during the build may stop only the milestones it names.
      const scoped = arr(g.milestones).length > 0;
      if (scoped && opts.skipScopedGaps) continue;
      if (scoped && opts.forMilestone && !g.milestones.includes(opts.forMilestone)) continue;
      const p = undecided(g.id);
      if (p) say('gap', g.id, `${p} (${g.question})`);
    }
    for (const u of plan.userStates) {
      if (u.design.trim().toUpperCase() !== 'GAP') continue;
      const answered = plan.gaps.some((g) => arr(g.userStateIds).includes(u.id) && !undecided(g.id));
      if (!answered) say('gap', u.id, `User state ${u.id} (${u.userType}, ${u.dataState}) has no designed screen, and no answered question covers it.`);
    }
  }
  if (stage === 'build') return problems;

  // 4. What each milestone claims.
  const evidenceProblem = (p) => {
    const rel = relPath(projectDir, p);
    if (!rel || !isInside(rel, config.evidenceDir)) return `"${p}" is not inside the evidence folder (${config.evidenceDir})`;
    const info = fileInfo(path.resolve(projectDir, p));
    if (!info.exists) return `the file "${p}" does not exist`;
    if (!info.size) return `the file "${p}" is empty`;
    return null;
  };

  for (const m of plan.milestones) {
    const claim = stage === 'done' || (stage === 'milestone' && m.id === opts.milestoneId) ? 'done' : m.status;
    if (stage === 'milestone' && m.id !== opts.milestoneId) continue;
    if (claim !== 'built' && claim !== 'done') continue;

    // 4a. The checks ran, and passed, on exactly this code.
    const vw = m.verifyWaiver ? undecided(`VW:${m.id}`) : 'none';
    if (vw === 'none') checkVerify(m);
    else if (vw) say('verify', m.id, vw);

    // 4b. Every criterion has proof.
    for (const c of m.criteria) {
      if (c.waiver) { // only the person can leave a criterion out
        const p = undecided(`W:${c.id}`);
        if (p) say('criterion', c.id, p);
        continue;
      }
      if (c.status === 'waived') { say('criterion', c.id, `Criterion ${c.id} is marked "waived" but has no waiver. Only the person can leave a criterion out.`); continue; }
      if (c.status !== 'met') { say('criterion', c.id, `Criterion ${c.id} is "${c.status}", not "met": ${c.text}`); continue; }
      if (!c.evidence.length) { say('evidence', c.id, `Criterion ${c.id} is marked met with no proof. Add a screenshot, recording or log: ${c.text}`); continue; }
      for (const e of c.evidence) { const p = evidenceProblem(e.path); if (p) say('evidence', c.id, `Proof for ${c.id}: ${p}.`); }
      if (c.kind === 'screen' && !c.evidence.some((e) => e.type === 'screenshot' || e.type === 'video')) {
        say('evidence', c.id, `Criterion ${c.id} is about a screen, so it needs a screenshot or a recording, not only a log.`);
      }
      if (claim === 'done') {
        if (!c.review || c.review.verdict !== 'met') say('review', c.id, `Criterion ${c.id} has not been confirmed by the reviewer (review verdict: ${c.review ? c.review.verdict : 'none'}).`);
        else if (!c.evidence.some((e) => e.by !== 'developer')) say('review', c.id, `Criterion ${c.id}: all proof comes from the developer agent. The reviewer must add its own.`);
      }
    }

    if (claim === 'done') {
      // 4c. The review really ran, on this code.
      if (git && m.commit) { let t = null; try { t = git.treeOfCommit(m.commit); } catch { /* reported by checkVerify */ } if (t) checkRun('reviewer', t, m.id); }
      // No open issue.
      for (const i of plan.issues) if (i.milestone === m.id) checkIssue(i);
      // 4d. No change to shared build setup without permission.
      if (git && m.commit) checkProtected(git.changedFiles(config.baseBranch, m.commit), m.id);
    }
  }
  if (stage === 'milestone' && !plan.milestones.some((m) => m.id === opts.milestoneId)) say('usage', 'plan', `There is no milestone ${opts.milestoneId}.`);

  // 5. The whole run claims done.
  if (stage === 'done' || plan.status === 'done') {
    for (const m of plan.milestones) if (m.status !== 'done') say('done', m.id, `Milestone ${m.id} (${m.title}) is "${m.status}", not "done".`);
    for (const i of plan.issues) checkIssue(i);
    const p = undecided('REVIEW');
    if (plan.humanReview.status === 'not_asked') say('review-list', 'REVIEW', 'The person has not been asked for their one list of problems yet.');
    else if (p) say('review-list', 'REVIEW', p);
    else if (!plan.humanReview.noProblems && !plan.issues.some((i) => i.foundBy === 'person')) {
      say('review-list', 'REVIEW', 'The person gave a list, but none of its points is recorded as an issue (foundBy "person"). Record each point, or set noProblems if they said there are none.');
    }
    for (const { m, c } of allCriteria(plan)) {
      if (c.waiver) continue; // judged above
      if (!c.qa || c.qa.verdict !== 'met') say('qa', c.id, `Final QA has not confirmed criterion ${c.id} of ${m.id} (QA verdict: ${c.qa ? c.qa.verdict : 'none'}): ${c.text}`);
      else if (!c.evidence.some((e) => e.by === 'qa')) say('qa', c.id, `Criterion ${c.id} is confirmed by QA without QA's own proof.`);
      else if (['android', 'ios'].includes(c.platform || (platforms.length === 1 && platforms[0])) && !c.evidence.some((e) => e.by === 'qa' && ['screenshot', 'video'].includes(e.type))) {
        say('qa', c.id, `Criterion ${c.id} is about a phone, so QA must show it with its own screenshot or recording from a phone.`);
      }
    }
    if (git) {
      checkProtected(git.changedSinceBase(config.baseBranch), 'the branch');
      const head = git.head();
      const tree = head ? git.treeOfCommit(head) : null;
      if (tree) {
        checkRun('reviewer', tree, 'the finished branch');
        checkRun('qa', tree, 'the finished branch');
        checkFinalVerify(tree);
      }
    }
  }
  return dedupe(problems);

  function checkRun(role, tree, where) {
    if (!config.reviews || !config.reviews.required) return;
    const runs = arr(state.runs).filter((r) => r.role === role && r.tree === tree);
    const who = role === 'qa' ? 'final QA agent' : 'review agent';
    if (!runs.length) return say('run', where, `No ${who} finished a run on exactly the code of ${where}. Code changed after a review must be reviewed again.`);
    const want = role === 'reviewer' ? config.reviews.reviewerModel : null;
    if (want && !runs.some((r) => String(r.model || '').toLowerCase().includes(want))) {
      say('run', where, `The review of ${where} ran on "${runs[runs.length - 1].model || 'an unknown model'}", not on ${want}.`);
    }
  }
  function checkFinalVerify(tree) {
    if (!plan.finalVerify) return say('verify', 'the finished branch', 'There is no result of the checks on the finished code. Run verify.mjs --label final and put the result file in "finalVerify".');
    const p = evidenceProblem(plan.finalVerify);
    if (p) return say('verify', 'the finished branch', `Final checks: ${p}.`);
    let r = null;
    try { r = JSON.parse(fs.readFileSync(path.resolve(projectDir, plan.finalVerify), 'utf8')); } catch { /* below */ }
    if (!r || r.ok !== true) say('verify', 'the finished branch', 'The checks on the finished code did not pass.');
    else if (r.tree !== tree) say('verify', 'the finished branch', 'The final checks ran on different code than the finished branch. Run verify.mjs --label final again.');
  }
  function checkVerify(m) {
    if (!m.verify) return say('verify', m.id, `Milestone ${m.id} has no result from the verify command. Run verify.mjs and put the result file's path in "verify".`);
    const p = evidenceProblem(m.verify);
    if (p) return say('verify', m.id, `Verify result for ${m.id}: ${p}.`);
    let result;
    try { result = JSON.parse(fs.readFileSync(path.resolve(projectDir, m.verify), 'utf8')); } catch { return say('verify', m.id, `Verify result for ${m.id} cannot be read. Run verify.mjs again.`); }
    if (result.ok !== true) return say('verify', m.id, `The checks for ${m.id} did not pass (${failedSteps(result)}). Fix the code and run verify.mjs again.`);
    if (!m.commit) return say('verify', m.id, `Milestone ${m.id} has no commit id.`);
    if (!git) return;
    let tree = null;
    try { tree = git.treeOfCommit(m.commit); } catch { /* unknown commit */ }
    if (!tree) return say('verify', m.id, `The commit ${m.commit} of ${m.id} does not exist in this repository.`);
    if (tree !== result.tree) say('verify', m.id, `The checks for ${m.id} ran on different code than its commit ${String(m.commit).slice(0, 8)}. Run verify.mjs again on the committed code.`);
  }
  function checkIssue(i) {
    if (i.status === 'open') {
      const tries = i.attempts >= 3 ? ' It was tried 3 times: stop and show the person what was tried.' : '';
      return say('issue', i.id, `Issue ${i.id} is still open: ${i.text}${tries}`);
    }
    if (i.status === 'fixed') {
      if (!arr(i.evidence).length) return say('issue', i.id, `Issue ${i.id} is marked fixed with no proof of the fix.`);
      for (const e of i.evidence) { const p = evidenceProblem(e); if (p) say('issue', i.id, `Proof for the fix of ${i.id}: ${p}.`); }
    }
    if (i.status === 'noted') {
      const c = i.criterion && allCriteria(plan).map((x) => x.c).find((x) => x.id === i.criterion);
      const broken = c && !c.waiver && (!c.review || c.review.verdict !== 'met' || (c.qa && c.qa.verdict !== 'met'));
      if (broken || i.foundBy === 'person') say('issue', i.id, `Issue ${i.id} is ${broken ? `about criterion ${i.criterion}, which is not confirmed` : 'from the person'}, so it cannot be set aside as a note. Fix it, or ask the person to accept it.`);
    }
    if (i.status === 'noted' && i.weight !== 'note') say('issue', i.id, `Issue ${i.id} was not reported as a note (weight: ${i.weight || 'missing'}), so it cannot be set aside as a note. Fix it, or ask the person to accept it (status "accepted", with their words under "acceptance").`);
    if (i.status === 'accepted') {
      const p = i.acceptance ? undecided(`ACC:${i.id}`) : `Issue ${i.id} is marked accepted, but only the person can accept a problem unfixed. Add "acceptance" with the reason and ask them.`;
      if (p) say('issue', i.id, p);
    }
  }
  function checkProtected(files, where) {
    if (files == null) return say('protected', where, `Cannot compare with the base branch "${config.baseBranch}". Set "baseBranch" in the config file.`);
    const allowed = plan.allowances.filter((a) => !undecided(a.id)).flatMap((a) => a.paths);
    for (const f of files) {
      if (matchesAny(f, config.protectedPaths) && !matchesAny(f, allowed)) {
        say('protected', f, `${f} is shared build setup and was changed without the person's permission. Undo the change, or add an allowance for it and ask the person.`);
      }
    }
  }
}

function failedSteps(result) {
  const failed = arr(result.steps).filter((s) => s.status === 'failed').map((s) => `${s.name} in ${s.workspace}`);
  return failed.length ? `failed: ${failed.join(', ')}` : 'no passing result';
}
function nonEmpty(s) { return typeof s === 'string' && s.trim().length > 0; }
function defaultFileInfo(abs) { try { const s = fs.statSync(abs); return { exists: s.isFile(), size: s.size }; } catch { return { exists: false, size: 0 }; } }
function dedupe(list) { const seen = new Set(); return list.filter((p) => { const k = p.code + p.where + p.message; if (seen.has(k)) return false; seen.add(k); return true; }); }

// ---- how well did the review do? (result against request, no code reading) --

export function reviewReport(plan) {
  const crit = new Map(allCriteria(plan).map(({ c }) => [c.id, c]));
  const issues = arr(plan.issues);
  const by = (who) => issues.filter((i) => i.foundBy === who).length;
  const late = issues.filter((i) => i.foundBy === 'qa' || i.foundBy === 'person');
  const escaped = late.filter((i) => i.criterion && crit.get(i.criterion)?.review?.verdict === 'met');
  const uncovered = late.filter((i) => !i.criterion);
  const caught = by('reviewer') + by('code-review');
  return {
    criteria: crit.size,
    foundBy: { developer: by('developer'), reviewer: by('reviewer'), codeReview: by('code-review'), qa: by('qa'), person: by('person') },
    reviewEscapes: escaped.map((i) => ({ issue: i.id, criterion: i.criterion, foundBy: i.foundBy, text: i.text })),
    notes: issues.filter((i) => i.status === 'noted').map((i) => ({ issue: i.id, foundBy: i.foundBy, text: i.text })),
    planMisses: uncovered.filter((i) => i.status !== 'noted').map((i) => ({ issue: i.id, foundBy: i.foundBy, text: i.text })),
    reviewCatchRate: caught + late.length ? Math.round((caught / (caught + late.length)) * 100) : null,
  };
}
