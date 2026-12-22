#!/usr/bin/env node
// SessionStart and SubagentStart: says where the product's code is, or that setup comes first.
import { runHook } from '../lib/hook.mjs';
import { readSetup, setupDone, needsRepo } from '../lib/setup.mjs';

runHook((input) => {
  const start = process.env.CLAUDE_PROJECT_DIR || input.cwd;
  const s = readSetup(start);
  if (!s && !needsRepo(start)) return;
  const text = s && setupDone(s)
    ? `The product's code is in ${s.productDir}, not in the starting folder. Work there: begin shell commands with cd ${s.productDir}. Paths such as factory/plan.json are inside it.`
    : 'No repository is connected in this cloud session. If the person wants to build something with the factory or set it up, use the skill enpitech:factory-setup first and guide them one step at a time. Otherwise ignore this.';
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: text } }));
});
