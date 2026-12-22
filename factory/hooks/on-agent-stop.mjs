#!/usr/bin/env node
// SubagentStop hook: records that a review or QA agent finished, on which model, on exactly which
// code. The "done" check counts only reviews recorded here, so a review cannot be claimed.
import { runHook, buildCtx } from '../lib/hook.mjs';
import { recordRun, readState, writeState } from '../lib/plan.mjs';
import { makeGit } from '../lib/git.mjs';
import { specsDir } from '../lib/config.mjs';

runHook((input) => {
  const ctx = buildCtx(input);
  if (!ctx.planRead.exists) return;
  const type = String(input.agent_type || '').split(':').pop();
  const { agents } = ctx.config;
  const role = agents.reviewer.includes(type) ? 'reviewer' : agents.qa.includes(type) ? 'qa' : null;
  if (!role) return;
  const git = makeGit(ctx.projectDir, [specsDir(ctx.config)]);
  if (!git.isRepo()) return;
  const run = { role, model: modelName(input.model), tree: git.treeOfWorktree(), head: git.head(), agent: input.agent_id || null, at: new Date().toISOString() };
  writeState(ctx.projectDir, ctx.config, recordRun(readState(ctx.projectDir, ctx.config), run));
});

function modelName(m) { return typeof m === 'string' ? m : (m && (m.id || m.model)) || null; }
