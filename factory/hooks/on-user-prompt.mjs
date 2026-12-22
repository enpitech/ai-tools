#!/usr/bin/env node
// UserPromptSubmit hook: when a message from the person arrives, remember which questions in the
// plan were open at that moment. This is how the gates know a reply came from the person and was
// not filled in by an agent. The reply's words are kept, so a quoted answer can be checked against
// them. Also runs after AskUserQuestion (the person clicked an answer). It never blocks.
import { runHook, buildCtx } from '../lib/hook.mjs';
import { hasKey } from '../lib/secrets.mjs';
import { stampAsks, writeState, humanWords } from '../lib/plan.mjs';

runHook((input) => {
  const ctx = buildCtx(input);
  if (!ctx.planRead.exists || ctx.planRead.error) return;
  const words = typeof input.prompt === 'string' ? humanWords(input.prompt) : answers(input.tool_response);
  if (!words.trim() || hasKey(words)) return; // not from the person, or a key: never stored
  const { state, stamped } = stampAsks(ctx.planRead.plan, ctx.state, words);
  if (!stamped.length) return;
  writeState(ctx.projectDir, ctx.config, state);
});

/** Only what the person chose or typed. The questions and the options are the agent's own words. */
function answers(response) {
  let r = response;
  if (typeof r === 'string') { try { r = JSON.parse(r); } catch { return ''; } }
  const given = r && typeof r.answers === 'object' && r.answers ? Object.values(r.answers) : [];
  return given.flat().filter((v) => typeof v === 'string').join('\n');
}
