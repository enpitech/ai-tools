#!/usr/bin/env node
// UserPromptSubmit hook: a key pasted into the chat never reaches the agent.
import { runHook } from '../lib/hook.mjs';
import { hasKey } from '../lib/secrets.mjs';
import { readSetup, needsRepo } from '../lib/setup.mjs';

runHook((input) => {
  const start = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  if (!readSetup(start) && !needsRepo(start)) return; // only while the factory is being connected or used
  if (!hasKey(input.prompt)) return;
  process.stdout.write(JSON.stringify({
    decision: 'block',
    reason: 'That message contained a key, so it was stopped and not sent to Claude. Keys go only in the cloud environment\'s "Network secrets". To be safe, delete this key in Atlassian and create a new one.',
  }));
});
