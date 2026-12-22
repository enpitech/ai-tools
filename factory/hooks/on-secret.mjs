#!/usr/bin/env node
// UserPromptSubmit hook: a key pasted into the chat never reaches the agent.
import { runHook } from '../lib/hook.mjs';
import { readSetup, needsRepo } from '../lib/setup.mjs';

const KEYS = /\b(ATATT3|ATCTT3|ATBB)[A-Za-z0-9_\-=]{16,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}|\bsk-ant-[A-Za-z0-9_-]{20,}/;
runHook((input) => {
  const start = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  if (!readSetup(start) && !needsRepo(start)) return; // only while the factory is being connected or used
  if (!KEYS.test(String(input.prompt || ''))) return;
  process.stdout.write(JSON.stringify({
    decision: 'block',
    reason: 'That message contained a key, so it was stopped and not sent to Claude. Keys go only in the cloud environment\'s "Network secrets". To be safe, delete this key in Atlassian and create a new one.',
  }));
});
