export const meta = {
  name: 'factory-build',
  description: 'Build an answered plan: each milestone is built, checked and reviewed, then the whole feature goes through QA',
  whenToUse: 'After the person answered. args: the exact output of plan-check.mjs --args build (or fix)',
  phases: [{ title: 'Build' }, { title: 'Review' }, { title: 'Gate' }, { title: 'Final QA' }],
}
const P = 'enpitech:'
const MAX = 3
const VERDICTS = { type: 'object', required: ['criteria', 'issues'], properties: {
  criteria: { type: 'array', items: { type: 'object', required: ['id', 'verdict'], properties: { id: { type: 'string' }, verdict: { enum: ['met', 'not_met', 'not_checked'] }, proof: { type: 'string' }, note: { type: 'string' } } } },
  issues: { type: 'array', items: { type: 'object', required: ['text', 'weight'], properties: { text: { type: 'string' }, weight: { enum: ['must', 'note'] }, criterion: { type: 'string' } } } } } }
const BUILT = { type: 'object', required: ['status', 'summary', 'gaps'], properties: { status: { enum: ['built', 'blocked'] }, commit: { type: 'string' }, summary: { type: 'string' }, gaps: { type: 'array', items: { type: 'string' } }, gotchas: { type: 'array', items: { type: 'string' } } } }
const GATE = { type: 'object', required: ['exitCode', 'output'], properties: { exitCode: { type: 'integer' }, output: { type: 'string' } } }

const WEIGHT = 'Give every issue a weight. `must` only when it breaks a criterion or a clear part of the request, breaks something that worked before this feature, loses or exposes someone\'s data, or can take the product down. Everything else is `note`: older problems the feature did not cause, very rare cases, style, ideas, housekeeping. A note is shown to the person and does not hold up the work. Leave out remarks nobody would act on: how the review was done, things that are fine, decisions already taken.'
let notes = [] // real, but not a reason to hold up the work: listed for the person and the developer

// Every id must come back "met" with proof. A missing id is a failure, not a pass.
function failures(ids, result, foundBy) {
  if (!result) return [{ foundBy, text: `The ${foundBy} did not finish` }]
  const isNote = (i) => i.weight === 'note' // a criterion that is really broken comes back as "not_met" below
  notes = [...notes, ...result.issues.filter((i) => isNote(i) && !notes.some((x) => x.text === i.text)).map((i) => ({ foundBy, criterion: i.criterion, text: i.text }))]
  const out = result.issues.filter((i) => !isNote(i)).map((i) => ({ foundBy, weight: 'must', criterion: i.criterion, text: i.text }))
  for (const id of ids) {
    const c = result.criteria.find((x) => x.id === id)
    if (!c) out.push({ foundBy, weight: 'must', criterion: id, text: `${id} was not reported at all` })
    else if (c.verdict !== 'met') out.push({ foundBy, weight: 'must', criterion: id, text: `${id} is ${c.verdict}: ${c.note || ''}` })
    else if (!c.proof) out.push({ foundBy, weight: 'must', criterion: id, text: `${id} is called met without proof` })
  }
  return out
}
const searched = new Set() // who has finished a full review of what; only then may the next one be narrow
async function review(what, ids, label, before = []) {
  const narrow = (who) => before.length && searched.has(`${who} ${what}`) ? `\nThis is a repeat review. Check that these problems are gone and that the fix broke nothing; do not search the rest again:\n${JSON.stringify(before)}` : ''
  const [spec, code] = await parallel([
    () => agent(`Review ${what}. Criteria: ${ids.join(', ')}. Return a verdict and your proof file for every id, plus every other real problem. ${WEIGHT}${narrow('spec')}`, { agentType: P + 'factory-reviewer', model: 'fable', phase: 'Review', label: `review ${label}`, schema: VERDICTS }),
    () => agent(`Review the code of ${narrow('code') ? `the last code commit of ${what}` : what} for real defects. Read every changed line and the code it touches: wrong results, crashes, missing cases, lost or exposed data, things that worked before and no longer do. Prove each suspicion by running the code; drop it if you cannot. Do not change any file. Return only proven defects as issues, and criteria as an empty list. ${WEIGHT}${narrow('code')}`, { model: 'opus', phase: 'Review', label: `code review ${label}`, schema: VERDICTS }),
  ])
  if (spec && ids.every((id) => spec.criteria.some((c) => c.id === id))) searched.add(`spec ${what}`)
  if (code) searched.add(`code ${what}`)
  return [...failures(ids, spec, 'reviewer'), ...failures([], code, 'code-review')]
}
const runGate = (m) => agent(`Run the gate command with: --stage milestone --milestone ${m.id}\nOnly if it exits 0: set the status of ${m.id} to "done" in factory/plan.json, add each of these notes to "issues" there (next free id, foundBy and criterion as given, weight "note", status "noted", text unchanged; skip one that is already there), and commit the factory/ folder. Notes: ${JSON.stringify(notes)}`, { agentType: P + 'factory-clerk', model: 'haiku', phase: 'Gate', label: `gate ${m.id}`, schema: GATE })
const stopWith = (reason, more) => ({ finished: false, reason, notes, ...more })

const all = args.milestones.flatMap((m) => m.criteria)
let gotchas = []
let questions = [] // small questions do not stop the rest; they are asked together before the final QA
if (args.mode === 'build') {
  for (const m of args.milestones) {
    if (m.status === 'done') { log(`${m.id} is already done`); continue }
    if (m.status === 'built') { // stopped after its review: when nothing is missing any more, it is not built again
      const gate = await runGate(m)
      if (gate && gate.exitCode === 0) { log(`${m.id} was already built and reviewed`); continue }
    }
    let problems = []
    let passed = false
    for (let n = 1; n <= MAX && !passed; n++) {
      const built = await agent(`${n === 1 ? (m.status === 'built' ? `Milestone ${m.id} (${m.title}) was built before. Apply what the person answered since then; if nothing changed for it, change no code and only confirm its proof is current.` : `Build milestone ${m.id} (${m.title}).`) : `Fix these problems in milestone ${m.id}, then prove it again:\n${JSON.stringify(problems)}`}\nNotes from earlier milestones: ${JSON.stringify(gotchas)}`, { agentType: P + 'factory-developer', phase: 'Build', label: `build ${m.id}${n > 1 ? ` (fix ${n - 1})` : ''}`, schema: BUILT })
      if (!built) { problems = [{ foundBy: 'developer', text: 'The developer agent did not finish' }]; continue }
      if (built.status === 'blocked') return stopWith('The build cannot go on without an answer', { milestone: m.id, questions: [...questions, ...built.gaps], summary: built.summary })
      questions = [...questions, ...built.gaps.filter((g) => !questions.includes(g))]
      gotchas = [...gotchas, ...(built.gotchas || [])]
      problems = await review(`milestone ${m.id} (its commit against the milestone before it)`, m.criteria, m.id, problems)
      if (problems.length) { log(`${m.id}: ${problems.length} problems, attempt ${n} of ${MAX}`); continue }
      const gate = await runGate(m)
      if (gate && gate.exitCode === 0) passed = true
      else problems = [{ foundBy: 'gate', text: gate ? gate.output : 'The gate did not run' }]
    }
    if (!passed) return stopWith(`${m.id} did not pass after ${MAX} attempts`, { milestone: m.id, problems })
  }
}

if (questions.length) return stopWith('Every milestone is done; these questions came up on the way', { questions })

// The finished feature: fix, check, review and test again until one round is clean on the same code.
let open = args.openIssues.map((i) => ({ id: i.id, weight: 'must', text: i.text }))
for (let n = 1; n <= MAX; n++) {
  const fixed = await agent(`${open.length ? `Fix these problems in the finished feature and look for the same mistake elsewhere:\n${JSON.stringify(open)}\n` : 'Do not change any code. '}Then, on the committed code, run verify.mjs with --all --label final and put its result file in "finalVerify" in factory/plan.json. If a milestone's proof changed, update it.`, { agentType: P + 'factory-developer', phase: 'Build', label: `finished feature, round ${n}`, schema: BUILT })
  if (!fixed) { open = [...open, { foundBy: 'developer', text: 'The developer agent did not finish' }]; continue }
  if (fixed.gaps.length || fixed.status === 'blocked') return stopWith('A question for the person came up', { questions: fixed.gaps, summary: fixed.summary })
  open = await review('the whole feature (the branch against the base branch)', all, `everything, round ${n}`, n > 1 ? open : [])
  if (open.length) continue
  const qa = await agent(`Test the finished feature against the whole specification. Criteria: ${all.join(', ')}. Return a verdict and your own proof file for every id, plus every other problem. ${WEIGHT}`, { agentType: P + 'factory-qa', model: 'sonnet', phase: 'Final QA', label: `QA, round ${n}`, schema: VERDICTS })
  open = failures(all, qa, 'qa')
  if (!open.length) return { finished: true, criteria: all.length, notes, next: 'Add each note to "issues" in the plan (weight "note", status "noted") if it is not there yet. Show the person the picture sheet and ask for one list of problems.' }
  log(`QA round ${n}: ${open.length} problems`)
}
return stopWith(`The finished feature still has problems after ${MAX} rounds`, { problems: open })
