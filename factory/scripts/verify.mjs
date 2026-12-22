#!/usr/bin/env node
// Runs the repository's own check commands (typecheck, lint, tests, build) as listed in the
// config file, prints a short summary, and writes a result file. The exit code decides:
// 0 = every step passed, 1 = something failed, 2 = could not run (config problem).
//
//   node verify.mjs --workspace web --label M1
//   node verify.mjs                 picks the workspace(s) from the files changed since the base branch
//   node verify.mjs --all
// Options: --project <dir>  --fail-fast
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { loadConfig, projectDirFrom, relPath, matchesAny, specsDir } from '../lib/config.mjs';
import { makeGit } from '../lib/git.mjs';
import { isMain } from '../lib/main.mjs';

export function parseArgs(argv) {
  const a = { workspaces: null, all: false, label: 'run', failFast: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--workspace') a.workspaces = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (k === '--all') a.all = true;
    else if (k === '--label') a.label = argv[++i].replace(/[^A-Za-z0-9_-]/g, '_');
    else if (k === '--project') a.project = argv[++i];
    else if (k === '--fail-fast') a.failFast = true;
    else a.unknown = k;
  }
  return a;
}

/** Config problems, in plain words. Empty = usable. */
export function configProblems(config) {
  const out = [];
  const ws = config.verify && config.verify.workspaces;
  if (!ws || !Object.keys(ws).length) return ['The config file lists no workspaces under "verify". Copy factory.config.example.json to factory.config.json and fill it in.'];
  for (const [name, w] of Object.entries(ws)) {
    if (!Array.isArray(w.steps) || !w.steps.length) { out.push(`Workspace "${name}" has no steps.`); continue; }
    for (const s of w.steps) {
      if (!s.name) out.push(`Workspace "${name}" has a step with no name.`);
      else if (typeof s.command === 'string' && s.command.trim()) continue;
      else if (!s.skipReason) out.push(`Step "${s.name}" in "${name}" has no command. Give the command, or a "skipReason" saying why it is not run.`);
    }
  }
  return out;
}

export function pickWorkspaces(config, args, changedFiles) {
  const all = Object.keys(config.verify.workspaces);
  if (args.all) return { names: all };
  if (args.workspaces) {
    const unknown = args.workspaces.filter((n) => !all.includes(n));
    return unknown.length ? { error: `Unknown workspace: ${unknown.join(', ')}. The config file has: ${all.join(', ')}.` } : { names: args.workspaces };
  }
  if (all.length === 1) return { names: all };
  if (!changedFiles) return { error: `Cannot tell which part of the repository changed. Say it: --workspace ${all.join(' or ')}.` };
  const names = all.filter((n) => changedFiles.some((f) => matchesAny(f, config.verify.workspaces[n].paths || [])));
  if (!names.length) return { error: `No changed file belongs to a workspace in the config file. Say which to check: --workspace ${all.join(' or ')}.` };
  return { names };
}

function runStep(command, cwd, env, timeoutMs, logStream) {
  return new Promise((resolve) => {
    const started = Date.now();
    const tail = [];
    let timedOut = false;
    // shell: true = cmd.exe on Windows, sh elsewhere. No bash needed.
    const child = spawn(command, { cwd, env: { ...process.env, ...env }, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const onData = (buf) => {
      logStream.write(buf);
      for (const line of buf.toString().split(/\r?\n/)) if (line.trim()) { tail.push(line.slice(0, 300)); if (tail.length > 12) tail.shift(); }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
      else child.kill('SIGKILL');
    }, timeoutMs);
    const done = (exitCode) => { clearTimeout(timer); resolve({ exitCode, timedOut, seconds: Math.round((Date.now() - started) / 1000), tail }); };
    child.on('error', (e) => { tail.push(String(e.message)); done(127); });
    child.on('close', (code) => done(code == null ? 1 : code));
  });
}

export async function run(argv, out = console.log, given = null) {
  const args = parseArgs(argv);
  if (args.unknown) { out(`Unknown option ${args.unknown}`); return 2; }
  const projectDir = projectDirFrom(args.project);
  const { config, source, error } = given ? { config: given.config, source: 'given', error: null } : loadConfig(projectDir);
  if (error) { out(error); return 2; }
  if (!source) { out('VERIFY: COULD NOT RUN\nThis repository has no typecheck, lint, test or build script and no factory.config.json, so there is nothing to check with.'); return 2; }
  const problems = configProblems(config);
  if (problems.length) { out('VERIFY: COULD NOT RUN\n' + problems.join('\n')); return 2; }

  const git = makeGit(projectDir, [specsDir(config)]);
  const inRepo = git.isRepo();
  const picked = pickWorkspaces(config, args, inRepo ? git.changedSinceBase(config.baseBranch) : null);
  if (picked.error) { out('VERIFY: COULD NOT RUN\n' + picked.error); return 2; }

  const dir = given ? given.outDir : path.resolve(projectDir, config.evidenceDir, 'verify');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = path.join(dir, `${args.label}-${stamp}`);
  const logStream = fs.createWriteStream(base + '.log');
  const timeoutMs = (config.verify.timeoutMinutes || 20) * 60 * 1000;

  const steps = [];
  let stop = false;
  for (const name of picked.names) {
    const w = config.verify.workspaces[name];
    const cwd = path.resolve(projectDir, w.cwd || '.');
    for (const s of w.steps) {
      const row = { workspace: name, name: s.name, command: s.command || null };
      if (!s.command) { steps.push({ ...row, status: 'skipped', skipReason: s.skipReason }); continue; }
      if (stop) { steps.push({ ...row, status: 'not_run' }); continue; }
      if (!fs.existsSync(cwd)) { steps.push({ ...row, status: 'failed', exitCode: 127, seconds: 0, tail: [`The folder ${w.cwd} does not exist.`] }); continue; }
      logStream.write(`\n===== ${name} / ${s.name}: ${s.command} =====\n`);
      const r = await runStep(s.command, cwd, w.env || {}, timeoutMs, logStream);
      steps.push({ ...row, status: r.timedOut ? 'timeout' : r.exitCode === 0 ? 'passed' : 'failed', exitCode: r.exitCode, seconds: r.seconds, tail: r.exitCode === 0 ? undefined : r.tail });
      if (r.exitCode !== 0 && args.failFast) stop = true;
    }
  }
  await new Promise((r) => logStream.end(r));

  const ran = steps.filter((s) => s.status !== 'skipped' && s.status !== 'not_run');
  const ok = ran.length > 0 && steps.every((s) => s.status === 'passed' || s.status === 'skipped');
  let tree = null;
  if (inRepo) { try { tree = git.treeOfWorktree(); } catch { tree = null; } }
  const result = {
    ok, at: new Date().toISOString(), label: args.label, workspaces: picked.names,
    branch: inRepo ? git.branch() : null, head: inRepo ? git.head() : null, tree,
    log: relPath(projectDir, base + '.log'), steps,
  };
  fs.writeFileSync(base + '.json', JSON.stringify(result, null, 2) + '\n');

  const word = { passed: 'PASS', failed: 'FAIL', timeout: 'TIMEOUT', skipped: 'SKIPPED', not_run: 'NOT RUN' };
  for (const s of steps) {
    const extra = s.status === 'skipped' ? ` (${s.skipReason})` : s.seconds != null ? ` ${s.seconds}s` : '';
    out(`${word[s.status].padEnd(8)} ${s.workspace} / ${s.name}${extra}`);
    if (s.status === 'failed' || s.status === 'timeout') for (const line of (s.tail || []).slice(-8)) out(`           | ${line}`);
  }
  if (!ran.length) out('Nothing was actually run, so this cannot count as a pass.');
  out(`VERIFY: ${ok ? 'PASSED' : 'FAILED'}`);
  out(`Result file: ${relPath(projectDir, base + '.json')}`);
  out(`Full log:    ${result.log}`);
  return ok ? 0 : 1;
}

if (isMain(import.meta.url)) run(process.argv.slice(2)).then((code) => process.exit(code));
