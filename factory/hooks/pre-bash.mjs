#!/usr/bin/env node
// PreToolUse hook for shell commands: no push, no commit on the shared branch, no change to
// shared build setup without the person's permission.
import { runHook, buildCtx, answerPreToolUse } from '../lib/hook.mjs';
import { decideBash } from '../lib/rules.mjs';

runHook((input) => {
  const command = input.tool_input && input.tool_input.command;
  if (typeof command !== 'string') return;
  answerPreToolUse(decideBash(command, buildCtx(input)));
}, { gate: true });
