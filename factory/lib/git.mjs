// Read-only git helpers. Never pushes, never writes git config, never touches the real index.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function run(cwd, args, env) {
  return execFileSync('git', args, {
    cwd, env: { ...process.env, ...(env || {}) }, encoding: 'utf8', windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

function tryRun(cwd, args, env) {
  try { return run(cwd, args, env); } catch { return null; }
}

export function currentBranch(cwd) {
  // Works on a branch with no commits too; returns null outside a repository or on a detached HEAD.
  return tryRun(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
}

/** What a git shortcut stands for on this computer, or null. */
export const aliasOf = (cwd, name) => (/^[\w-]+$/.test(name) ? tryRun(cwd, ['config', '--get', `alias.${name}`]) : null);
/** True when a setting sends "git push origin HEAD" somewhere other than the branch of the same name. */
export function pushMapped(cwd) {
  return Boolean(tryRun(cwd, ['config', '--get-regexp', '^remote\\.origin\\.(push|mirror)$'])) || ['upstream', 'tracking'].includes(tryRun(cwd, ['config', '--get', 'push.default']));
}

export function makeGit(projectDir, excludeRel = []) {
  const excludes = excludeRel.filter(Boolean);

  function withTempIndex(fn) {
    const tmp = path.join(os.tmpdir(), `factory-kit-index-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    try { return fn({ GIT_INDEX_FILE: tmp }, tmp); } finally { fs.rmSync(tmp, { force: true }); fs.rmSync(tmp + '.lock', { force: true }); }
  }
  function dropExcluded(env) {
    if (excludes.length) run(projectDir, ['rm', '-r', '-f', '--cached', '-q', '--ignore-unmatch', '--', ...excludes], env);
  }

  return {
    isRepo: () => tryRun(projectDir, ['rev-parse', '--is-inside-work-tree']) === 'true',
    branch: () => currentBranch(projectDir),
    head: () => tryRun(projectDir, ['rev-parse', 'HEAD']),
    resolve: (rev) => tryRun(projectDir, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]),
    /** Id of the files as they are on disk now (plan and evidence folders left out). */
    treeOfWorktree() {
      return withTempIndex((env, tmp) => {
        const realIndex = tryRun(projectDir, ['rev-parse', '--git-path', 'index']);
        if (realIndex) {
          const abs = path.resolve(projectDir, realIndex);
          if (fs.existsSync(abs)) fs.copyFileSync(abs, tmp); // reuse git's file cache: much faster
        }
        run(projectDir, ['add', '-A', '--', '.'], env);
        dropExcluded(env);
        return run(projectDir, ['write-tree'], env);
      });
    },
    /** Id of the files in a commit (same folders left out), so it can be compared with treeOfWorktree. */
    treeOfCommit(commit) {
      return withTempIndex((env) => {
        run(projectDir, ['read-tree', commit], env);
        dropExcluded(env);
        return run(projectDir, ['write-tree'], env);
      });
    },
    /** Files changed between the base branch and a commit. Null when the base cannot be found. */
    changedFiles(base, commit) {
      const baseRev = this.resolve(base) || this.resolve(`origin/${base}`);
      if (!baseRev) return null;
      const mb = tryRun(projectDir, ['merge-base', baseRev, commit]);
      if (!mb) return null;
      const out = tryRun(projectDir, ['diff', '--name-only', '--no-renames', '-z', mb, commit]);
      return out == null ? null : out.split('\0').filter(Boolean);
    },
    /** Files changed on disk compared with the base branch (committed or not). */
    changedSinceBase(base, { relative = false } = {}) {
      const baseRev = this.resolve(base) || this.resolve(`origin/${base}`);
      if (!baseRev) return null;
      const mb = tryRun(projectDir, ['merge-base', baseRev, 'HEAD']) || baseRev;
      const tracked = tryRun(projectDir, ['diff', '--name-only', '--no-renames', ...(relative ? ['--relative'] : []), '-z', mb]) || '';
      const untracked = tryRun(projectDir, ['ls-files', '--others', '--exclude-standard', '-z']) || '';
      return [...new Set([...tracked.split('\0'), ...untracked.split('\0')].filter(Boolean))];
    },
  };
}
