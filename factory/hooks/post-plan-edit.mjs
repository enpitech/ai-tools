#!/usr/bin/env node
// PostToolUse hook for file edits: after the plan file changes, check what it now claims.
// A milestone marked done without proof, or with an open issue, is reported back to the agent
// at once (exit code 2 = the message goes to the agent).
import path from 'node:path';
import { runHook, buildCtx } from '../lib/hook.mjs';
import { checkPlan } from '../lib/plan.mjs';
import { makeGit } from '../lib/git.mjs';
import { specsDir } from '../lib/config.mjs';

runHook((input) => {
  const t = input.tool_input || {};
  const file = t.file_path;
  if (typeof file !== 'string') return;
  const ctx = buildCtx(input);
  const { config, projectDir, planRead } = ctx;
  const abs = path.resolve(ctx.cwd, file);
  if (abs.toLowerCase() !== path.resolve(projectDir, config.planFile).toLowerCase()) return;

  let problems;
  if (planRead.error) problems = [{ message: planRead.error }];
  else {
    const git = makeGit(projectDir, [specsDir(config)]);
    problems = checkPlan(planRead.plan, 'claims', { state: ctx.state, config, projectDir, git: git.isRepo() ? git : null });
  }
  if (!problems.length) return;
  const lines = problems.slice(0, 12).map((p, n) => `${n + 1}. ${p.message}`);
  if (problems.length > 12) lines.push(`...and ${problems.length - 12} more.`);
  process.stderr.write(`The plan file was saved, but it claims things the gates refuse:\n${lines.join('\n')}\nCorrect the plan so it matches what is really proven (for example set the milestone back to "in_progress"), then do the missing work.\n`);
  process.exitCode = 2;
});
