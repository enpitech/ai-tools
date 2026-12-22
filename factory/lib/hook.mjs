// Shared plumbing for the hook commands: read the event from stdin, answer in Claude Code's format.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, projectDirFrom, specsDir } from './config.mjs';
import { readPlan, readState, checkPlan } from './plan.mjs';
import { readSetup, setupDone, needsRepo } from './setup.mjs';
import { currentBranch, makeGit } from './git.mjs';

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
    engaged: Boolean(setup) || (planRead.exists && (!planRead.plan || planRead.plan.status === 'active')),
    setup, setupReady: setupDone(setup) && !needsRepo(start), config, configError, projectDir, cwd: input.cwd || projectDir, kitDir: KIT_DIR, planRead, state,
    branchOf: (dir) => currentBranch(dir),
    doneProblems: () => {
      if (!planRead.exists) return [{ message: 'There is no plan file.' }];
      if (planRead.error) return [{ message: planRead.error }];
      const git = makeGit(projectDir, [specsDir(config)]);
      return checkPlan(planRead.plan, 'done', { state, config, projectDir, git: git.isRepo() ? git : null });
    },
  };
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
 * Runs a hook. If the hook itself breaks, the tool call is NOT blocked (a broken gate must not lock
 * the person out of their session); the error is shown instead. Exit code 1 = "hook error, carry on".
 */
export async function runHook(fn) {
  try {
    const input = await readInput();
    await fn(input);
    process.exitCode = process.exitCode || 0;
  } catch (e) {
    process.stderr.write(`factory-kit hook error (the action was not blocked): ${e && e.stack ? e.stack : e}\n`);
    process.exitCode = 1;
  }
}
