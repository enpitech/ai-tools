#!/usr/bin/env node
// PreToolUse hook for starting a workflow: the build starts only on an answered plan, on a feature
// branch, and with the plan's own complete list of criteria.
import { runHook, buildCtx, answerPreToolUse } from '../lib/hook.mjs';
import { decideWorkflow } from '../lib/rules.mjs';

runHook((input) => {
  answerPreToolUse(decideWorkflow(input.tool_input || {}, buildCtx(input)));
}, { gate: true });
