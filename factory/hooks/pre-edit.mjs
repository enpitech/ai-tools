#!/usr/bin/env node
// PreToolUse hook for file edits: lockfiles and build configuration need the person's permission;
// no code before the questions are answered; the gates' own files are off limits.
import { runHook, buildCtx, answerPreToolUse } from '../lib/hook.mjs';
import { decideEdit } from '../lib/rules.mjs';

runHook((input) => {
  const t = input.tool_input || {};
  const file = t.file_path || t.notebook_path;
  if (typeof file !== 'string') return;
  answerPreToolUse(decideEdit(file, buildCtx(input)));
}, { gate: true });
