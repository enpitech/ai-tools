#!/usr/bin/env node
// UserPromptSubmit hook: when a message from the person arrives, remember which questions in the
// plan were open at that moment. This is how the gates know a reply came from the person and was
// not filled in by an agent. The reply's words are kept, so a quoted answer can be checked against
// them. Also runs after AskUserQuestion (the person clicked an answer). It never blocks.
import { runHook, buildCtx } from '../lib/hook.mjs';
import { stampAsks, writeState, humanWords } from '../lib/plan.mjs';

runHook((input) => {
  const ctx = buildCtx(input);
  if (!ctx.planRead.exists || ctx.planRead.error) return;
  const words = typeof input.prompt === 'string' ? humanWords(input.prompt) : flatten(input.tool_response);
  if (!words.trim()) return; // not from the person
  const { state, stamped } = stampAsks(ctx.planRead.plan, ctx.state, words);
  if (!stamped.length) return;
  writeState(ctx.projectDir, ctx.config, state);
});

function flatten(v) {
  if (v == null) return '';
  if (typeof v !== 'object') return String(v);
  return Object.values(v).map(flatten).join(' \n ');
}
