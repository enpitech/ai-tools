#!/usr/bin/env node
// PreToolUse hook for starting a subagent: no developer agent before the plan is complete and
// the person has answered the open questions.
import { runHook, buildCtx, answerPreToolUse } from '../lib/hook.mjs';
import { decideAgent } from '../lib/rules.mjs';

runHook((input) => {
  answerPreToolUse(decideAgent(input.tool_input || {}, buildCtx(input)));
}, { gate: true });
