export const meta = {
  name: 'factory-plan',
  description: 'Plan a feature: research, a numbered specification, and an independent hunt for gaps',
  whenToUse: 'Start of a factory run. args: { request, design }',
  phases: [{ title: 'Research' }, { title: 'Specification' }, { title: 'Gap check' }],
}
if (!args || !args.request) throw new Error('args.request is required: the person\'s request in their own words')
const P = 'enpitech:'
const ask = `The person's request, word for word:\n"""\n${args.request}\n"""\nDesigns: ${JSON.stringify(args.design || [])}`

phase('Research')
const facts = await agent(`${ask}\n\nCollect the facts for this feature.`, { agentType: P + 'factory-researcher', model: 'sonnet', label: 'research' })
if (!facts) throw new Error('Research did not finish')

phase('Specification')
const wrote = await agent(`${ask}\n\nWrite factory/plan.json and factory/ARCHITECTURE.md from factory/CONTEXT.md. gapCheck.status stays "not_run". Finish only when the plan stage passes.`, { agentType: P + 'factory-planner', label: 'specification' })
if (!wrote) throw new Error('The specification was not written')

const GAPS = { type: 'object', required: ['gaps'], properties: { gaps: { type: 'array', items: { type: 'object', required: ['what', 'suggestion'], properties: { what: { type: 'string' }, suggestion: { type: 'string' }, needsPerson: { type: 'boolean' } } } } } }
phase('Gap check')
const found = await agent(`${ask}\n\nTry to break the plan in factory/plan.json. Assume it has holes. Check: every part of the request and design has a criterion; every user type x data state has a designed screen or a question; every fact on screen has a rule, a real example and an answer for empty or wrong data; every action (download, share, sign in) has a criterion that really performs it; nothing can be read in two ways. Do not edit the plan. Return each gap with a suggested answer.`, { agentType: P + 'factory-reviewer', model: 'fable', label: 'gap check', schema: GAPS })
if (!found) throw new Error('The gap check did not finish')
log(`${found.gaps.length} gaps found`)
const done = await agent(`Work these gaps into factory/plan.json. What the request or design already answers becomes a criterion; everything else becomes a question under "gaps", in plain language, with the suggested answer. Drop none.\n${JSON.stringify(found.gaps)}\n\nThen set gapCheck.status to "asked", say in gapCheck.checked what was checked, make sure the plan stage passes, and commit the factory/ folder.`, { agentType: P + 'factory-planner', label: 'add the questions' })
if (!done) throw new Error('The questions were not added')
return { next: 'Ask the person every open question in factory/plan.json and show the user-state table. Then stop and wait.', gapsFound: found.gaps.length }
