// Where the product's code is, and whether this cloud machine is ready to work on it.
// A cloud session can start without a repository. The person gives a Bitbucket link, factory.setup.json
// remembers it, and the product is cloned into a folder next to that file. Keys are never read, asked for or printed:
// Claude's cloud adds them to the requests outside this machine.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SETUP_FILE = 'factory.setup.json';

export function readSetup(startDir) {
  const file = path.join(startDir, SETUP_FILE);
  if (!fs.existsSync(file)) return null;
  const s = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const safe = /^[A-Za-z0-9._-]+$/;
  for (const k of ['workspace', 'repository']) if (!safe.test(s[k] || '')) throw new Error(`${SETUP_FILE}: "${k}" is missing or not a plain name.`);
  const folder = s.folder || 'product';
  if (!safe.test(folder) || folder.startsWith('.')) throw new Error(`${SETUP_FILE}: "folder" must be a plain folder name.`);
  return { baseBranch: 'main', mobile: false, ...s, folder, startDir, productDir: path.join(startDir, folder) };
}

/** A link such as https://bitbucket.org/acme/shop/src/main/ -> { workspace, repository } */
export function parseRepoLink(link) {
  const m = /^(?:https?:\/\/)?(?:[^@/\s]+@)?bitbucket\.org[/:]([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:[/?#].*)?$/.exec(String(link || '').trim());
  return m ? { workspace: m[1], repository: m[2] } : null;
}

/** GitHub needs no setup: Claude's cloud sessions open those repositories themselves. */
export const isGithubLink = (link) => /^(?:https?:\/\/)?(?:[^@/\s]+@)?(?:www\.)?github\.com[/:][^/\s]+\/[^/\s]+/i.test(String(link || '').trim());

function insideRepo(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return true;
    if (path.dirname(d) === d) return false;
  }
}

/** An empty cloud session: no product here and none chosen yet. */
export function needsRepo(startDir, env = process.env) {
  return env.CLAUDE_CODE_REMOTE === 'true' && !fs.existsSync(path.join(startDir, SETUP_FILE))
    && !insideRepo(startDir);
}

export const cloneUrl = (s) => `https://bitbucket.org/${s.workspace}/${s.repository}.git`;
export const apiUrl = (s, rest = '') => `https://api.bitbucket.org/2.0/repositories/${s.workspace}/${s.repository}${rest}`;
const stampFile = (s) => path.join(os.tmpdir(), `factory-setup-${s.workspace}-${s.repository}.ok`);
export const setupDone = (s) => !s || (fs.existsSync(stampFile(s)) && fs.existsSync(path.join(s.productDir, '.git')));
export const markSetup = (s, ok) => (ok ? fs.writeFileSync(stampFile(s), new Date().toISOString()) : fs.rmSync(stampFile(s), { force: true }));

function sh(cmd, args, cwd) {
  try {
    const out = execFileSync(cmd, args, { cwd, encoding: 'utf8', timeout: 300000, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    return { ok: true, out: out.trim() };
  } catch (e) { return { ok: false, out: String(e.stderr || e.message).trim() }; }
}
export function apiGet(url, run = sh) {
  const r = run('curl', ['-sS', '-m', '30', '-o', '-', '-w', '\n%{http_code}', '-H', 'Accept: application/json', url]);
  if (!r.ok) return { status: 0, body: null, error: r.out };
  const i = r.out.lastIndexOf('\n');
  let body = null; try { body = JSON.parse(r.out.slice(0, i)); } catch { /* not JSON */ }
  return { status: Number(r.out.slice(i + 1)), body };
}

/**
 * The steps in order. It stops at the first one that is not ready, so the person gets one thing to do.
 * @returns [{ id, ok, who: 'person'|'admin', say }]
 */
export function checkSetup(s, { run = sh, env = process.env } = {}) {
  const steps = [];
  const step = (id, ok, who, say) => { steps.push({ id, ok, who, say: ok ? '' : say }); return ok; };

  if (!step('cloud', env.CLAUDE_CODE_REMOTE === 'true', 'person', 'This session runs on your computer. Start a new one and choose the cloud environment instead.')) return steps;

  const read = run('git', ['ls-remote', '--heads', cloneUrl(s), s.baseBranch]);
  if (!step('code-access', read.ok, 'person', 'CODE_KEY')) return steps;
  if (!step('main-branch', read.out.length > 0, 'admin', `The repository has no branch called "${s.baseBranch}".`)) return steps;

  const api = apiGet(apiUrl(s, '/pullrequests?pagelen=1'), run);
  if (!step('pull-request-access', api.status === 200, 'person', 'PR_KEY')) return steps;

  if (!fs.existsSync(path.join(s.productDir, '.git'))) {
    const c = run('git', ['clone', '--quiet', cloneUrl(s), s.productDir]);
    if (!step('copy-code', c.ok, 'admin', `Copying the code failed: ${c.out.slice(-400)}`)) return steps;
  } else step('copy-code', true);

  // A dry run asks Bitbucket for write permission without changing anything.
  const push = run('git', ['push', '--dry-run', '--quiet', 'origin', `HEAD:refs/heads/factory/access-check`], s.productDir);
  if (!step('write-access', push.ok, 'person', 'WRITE_KEY')) return steps;
  return steps;
}
