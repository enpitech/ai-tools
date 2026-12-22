// Loads the kit's per-repository config. No network, no writes.
import fs from 'node:fs';
import path from 'node:path';
import { readSetup } from './setup.mjs';

export const DEFAULTS = {
  // Committed with the branch (not under .claude, which some repositories ignore).
  planFile: 'factory/plan.json',
  evidenceDir: 'factory/evidence',
  stateFile: 'factory/.gate-state.json',
  baseBranch: 'main',
  protectedBranches: ['main', 'master'],
  // "feature-branch" = agents may publish their own branch (a cloud machine is temporary, and Expo builds
  //   from the published branch), never a protected one, never with force. The pull request check is the gate.
  // "block" = never; "ask-when-done" = the person is asked, and only once the plan passes the "done" check.
  push: 'feature-branch',
  // Reviews count only when the hook saw the review agent finish, on this model, on exactly this code.
  reviews: { required: true, reviewerModel: 'fable' },
  blockNoVerify: true,
  protectSettings: true,
  // Shared build setup. Patterns without a slash match the file name in any folder.
  protectedPaths: [
    'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', '.npmrc',
    'Podfile', 'Podfile.lock', 'Gemfile', 'Gemfile.lock',
    'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'gradle.properties',
    '**/gradle/wrapper/**', '**/*.xcodeproj/**', 'CMakeLists.txt',
    'tsconfig*.json', 'eslint.config.*', '.eslintrc*', 'babel.config.*', 'metro.config.*',
    'vite.config.*', 'webpack.config.*', 'app.config.*', 'eas.json',
    'bitbucket-pipelines.yml', '.github/**', '.eas/**', 'factory.config.json',
  ],
  agents: {
    developer: ['factory-developer'],
    reviewer: ['factory-reviewer'],
    qa: ['factory-qa'],
    allowedBeforeBuild: ['factory-researcher', 'factory-planner', 'factory-reviewer', 'Explore', 'claude-code-guide'],
  },
  verify: { timeoutMinutes: 20, workspaces: {} },
};

export const CONFIG_NAMES = ['factory.config.json', '.claude/factory.config.json'];

export function projectDirFrom(explicit, hookInput) {
  if (explicit) return path.resolve(explicit);
  const start = path.resolve(process.env.CLAUDE_PROJECT_DIR || (hookInput && hookInput.cwd) || process.cwd());
  const setup = readSetup(start); // cloud session without a repository: the product sits in a folder
  return setup ? setup.productDir : start;
}

export function parseConfig(text) {
  return merge(DEFAULTS, JSON.parse(text.replace(/^\uFEFF/, '')));
}

export function loadConfig(projectDir) {
  for (const name of CONFIG_NAMES) {
    const file = path.join(projectDir, name);
    if (!fs.existsSync(file)) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
      return { config: merge(DEFAULTS, raw), source: file, error: null };
    } catch (e) {
      return { config: structuredClone(DEFAULTS), source: file, error: `The config file ${name} is not valid JSON: ${e.message}` };
    }
  }
  const config = withDetectedChecks(structuredClone(DEFAULTS), projectDir);
  return { config, source: Object.keys(config.verify.workspaces).length ? 'detected' : null, error: null };
}

const CHECKS = ['typecheck', 'lint', 'test', 'build'];
/** No config file: use the project's own scripts (typecheck, lint, test, build), also in apps/ and packages/. */
export function withDetectedChecks(config, projectDir) {
  if (Object.keys(config.verify.workspaces).length) return config;
  const dirs = ['.'];
  for (const group of ['apps', 'packages']) {
    try { for (const d of fs.readdirSync(path.join(projectDir, group))) dirs.push(`${group}/${d}`); } catch { /* no such folder */ }
  }
  for (const dir of dirs) {
    let scripts;
    try { scripts = JSON.parse(fs.readFileSync(path.join(projectDir, dir, 'package.json'), 'utf8')).scripts || {}; } catch { continue; }
    const steps = CHECKS.filter((c) => scripts[c]).map((c) => ({ name: c, command: `npm run ${c}` }));
    if (steps.length) config.verify.workspaces[dir === '.' ? 'root' : dir] = { cwd: dir, paths: dir === '.' ? ['**'] : [`${dir}/**`], steps };
  }
  return config;
}

function merge(base, over) {
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(over || {})) {
    if (k.startsWith('//')) continue;
    if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
      out[k] = merge(out[k], v);
    } else out[k] = v;
  }
  return out;
}

// ---- paths -----------------------------------------------------------------

/** Path relative to the project, forward slashes. Null when outside the project. */
export function relPath(projectDir, file) {
  if (!file) return null;
  const abs = path.resolve(projectDir, file);
  const rel = path.relative(projectDir, abs);
  if (rel === '' ) return '.';
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

/** The folder with the plan, notes and proof. It is not part of the product's code. */
export function specsDir(config) {
  return path.posix.dirname(config.planFile.replace(/\\/g, '/'));
}

export function globToRegExp(glob) {
  let g = glob.replace(/\\/g, '/');
  if (!g.includes('/')) g = '**/' + g;
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        if (g[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$', 'i');
}

export function matchesAny(rel, globs) {
  if (!rel) return false;
  return (globs || []).some((g) => globToRegExp(g).test(rel));
}

export function isInside(rel, dirRel) {
  if (!rel || !dirRel) return false;
  const d = dirRel.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const r = rel.toLowerCase();
  return r === d || r.startsWith(d + '/');
}
