// Shared plumbing for the hook commands: read the event from stdin, answer in Claude Code's format.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, projectDirFrom, specsDir } from './config.mjs';
import { readPlan, readState, checkPlan } from './plan.mjs';
import { readSetup, setupDone, needsRepo } from './setup.mjs';
import { currentBranch, makeGit, aliasOf, pushMapped } from './git.mjs';

export const KIT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export async function readInput() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) raw += chunk;
  return raw.trim() ? JSON.parse(raw) : {};
}

export function buildCtx(input) {
  const projectDir = projectDirFrom(null, input);
  const { config, error: configError } = loadConfig(projectDir);
  const start = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const setup = readSetup(start);
  const planRead = readPlan(projectDir, config);
  const state = readState(projectDir, config);
  return {
    // The gates apply to factory work only: an active run, or a session the setup connected.
    // A run made on this branch keeps them on whatever its status says, so an agent cannot switch them off.
    engaged: Boolean(setup) || runOnThisBranch(projectDir, config, planRead),
    setup, setupReady: setupDone(setup) && !needsRepo(start), config, configError, projectDir, cwd: input.cwd || projectDir, kitDir: KIT_DIR, planRead, state,
    branchOf: (dir) => currentBranch(dir), aliasOf, pushMapped,
    doneProblems: () => {
      if (!planRead.exists) return [{ message: 'There is no plan file.' }];
      if (planRead.error) return [{ message: planRead.error }];
      const git = makeGit(projectDir, [specsDir(config)]);
      return checkPlan(planRead.plan, 'done', { state, config, projectDir, git: git.isRepo() ? git : null });
    },
  };
}

function runOnThisBranch(projectDir, config, planRead) {
  if (planRead.exists && (!planRead.plan || planRead.plan.status === 'active')) return true;
  if (!planRead.exists && !fs.existsSync(path.resolve(projectDir, config.stateFile)) && !fs.existsSync(path.resolve(projectDir, specsDir(config)))) return false;
  const git = makeGit(projectDir);
  const shared = `origin/${config.baseBranch}`; // the published branch: a local copy of it can be moved
  const changed = git.changedSinceBase(git.resolve(shared) ? shared : config.baseBranch, { relative: true });
  if (!changed) return planRead.exists; // cannot tell: keep the rules on
  return Boolean(changed.some((f) => f === config.planFile || f === config.stateFile));
}

/** Answer of a PreToolUse hook. "deny" stops the tool call and gives the reason to the agent. */
export function answerPreToolUse(result) {
  if (!result || result.decision === 'allow') return; // say nothing: the normal permission flow continues
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: result.decision, // "deny" or "ask"
      permissionDecisionReason: result.message,
    },
  }));
}

/**
 * Runs a hook. If a gate itself breaks during factory work, the action is refused. Without factory
 * work the error is only shown (exit code 1), so a fault here never stops people who do not use it.
 */
export async function runHook(fn, { gate = false } = {}) {
  let input = {};
  try {
    input = await readInput();
    await fn(input);
    process.exitCode = process.exitCode || 0;
  } catch (e) {
    if (gate && factoryFilesPresent(input)) {
      return answerPreToolUse({ decision: 'deny', message: `The factory's own check failed (${e && e.message}), so this action was refused. Tell the person; a new session usually clears it, otherwise a developer must look.` });
    }
    process.stderr.write(`factory hook error (the action was not blocked): ${e && e.stack ? e.stack : e}\n`);
    process.exitCode = 1;
  }
}

function factoryFilesPresent(input) {
  const start = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  return ['factory.setup.json', 'factory/plan.json', 'factory/.gate-state.json', 'factory.config.json'].some((f) => fs.existsSync(path.join(start, f)));
}
