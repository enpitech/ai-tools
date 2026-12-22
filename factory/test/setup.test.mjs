import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readSetup, checkSetup, markSetup, setupDone, parseRepoLink, needsRepo } from '../lib/setup.mjs';
import { decideWorkflow, decideBash } from '../lib/rules.mjs';
import { loadConfig } from '../lib/config.mjs';
import { tmpDir, write, node, config } from './helpers.mjs';

const SETUP = { workspace: 'acme', repository: `shop-${process.pid}`, needsExpo: true };
const cloud = { CLAUDE_CODE_REMOTE: 'true' };
function world(t, broken = {}) {
  const dir = tmpDir(t); write(dir, 'factory.setup.json', SETUP);
  const s = readSetup(dir); const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    if (cmd === 'curl') return { ok: true, out: `{}\n${broken.api || 200}` };
    if (args[0] === 'ls-remote') return broken.read ? { ok: false, out: 'denied' } : { ok: true, out: 'abc refs/heads/main' };
    if (args[0] === 'clone') { write(s.productDir, '.git/HEAD', 'x'); write(s.productDir, 'factory.config.json', '{}'); return { ok: true, out: '' }; }
    if (args[0] === 'push') return { ok: !broken.write, out: '' };
    throw new Error(args.join(' '));
  };
  t.after(() => markSetup(s, false));
  return { dir, s, run, calls };
}
const last = (steps) => { const x = steps.at(-1); return [x.id, x.ok]; };

test('setup: stops at the first missing step, so there is one thing to do', (t) => {
  assert.deepEqual(last(checkSetup(world(t).s, { env: {}, run: () => assert.fail() })), ['cloud', false]);
  for (const [broken, id] of [[{ read: true }, 'code-access'], [{ api: 401 }, 'pull-request-access'], [{ write: true }, 'write-access']]) {
    const w = world(t, broken);
    assert.deepEqual(last(checkSetup(w.s, { env: cloud, run: w.run })), [id, false]);
  }
});
test('setup: a full pass copies the code and changes nothing on Bitbucket', (t) => {
  const w = world(t);
  assert.ok(checkSetup(w.s, { env: cloud, run: w.run }).every((x) => x.ok));
  assert.ok(w.calls.filter((c) => c.includes('push')).every((c) => c.includes('--dry-run')));
  assert.equal(setupDone(w.s), false, 'ready only when the check itself says so');
  markSetup(w.s, true); assert.equal(setupDone(w.s), true);
});
test('setup: names that could change a command are refused', (t) => {
  const dir = tmpDir(t);
  for (const bad of [{ workspace: 'a/../b' }, { repository: 'x; rm' }, { folder: '../out' }, { folder: '.git' }]) {
    write(dir, 'factory.setup.json', { ...SETUP, ...bad }); assert.throws(() => readSetup(dir));
  }
});
test('setup: the factory does not start before it; merging by address is refused', () => {
  const c = { config: config(), projectDir: '/p', planRead: { exists: false }, setup: {}, setupReady: false };
  assert.equal(decideWorkflow({ name: 'enpitech:factory-plan' }, c).decision, 'deny');
  assert.equal(decideWorkflow({ name: 'enpitech:factory-plan' }, { ...c, setupReady: true }).decision, 'allow');
  assert.equal(decideBash('curl -X POST https://api.bitbucket.org/2.0/repositories/a/b/pullrequests/4/merge', c).decision, 'deny');
});
test('setup: a pasted key is stopped, ordinary text is not', (t) => {
  const dir = tmpDir(t); write(dir, 'factory.setup.json', SETUP); const send = (prompt) => node(dir, 'hooks/on-secret.mjs', [], JSON.stringify({ prompt })).out;
  const fake = 'ATATT3' + 'x'.repeat(40);
  const out = send(`here it is ${fake}`);
  assert.equal(JSON.parse(out).decision, 'block'); assert.ok(!out.includes(fake));
  assert.equal(send('I created the token and saved it'), '');
  fs.rmSync(path.join(dir, 'factory.setup.json')); assert.equal(send(fake), '', 'silent outside factory work');
});
test('setup: the session is told to set up first, then where the code is', (t) => {
  const w = world(t);
  const say = (e) => JSON.parse(node(w.dir, 'hooks/on-start.mjs', [], JSON.stringify({ hook_event_name: e, cwd: w.dir })).out).hookSpecificOutput;
  assert.match(say('SessionStart').additionalContext, /enpitech:factory-setup/);
  checkSetup(w.s, { env: cloud, run: w.run }); markSetup(w.s, true);
  const r = say('SubagentStart'); assert.equal(r.hookEventName, 'SubagentStart'); assert.ok(r.additionalContext.includes(path.join(w.dir, 'product')));
  assert.ok(fs.existsSync(w.s.productDir));
});

test('setup: the person gives a normal Bitbucket link', (t) => {
  for (const l of ['https://bitbucket.org/acme/shop', 'https://bitbucket.org/acme/shop/src/main/', 'bitbucket.org/acme/shop.git', 'https://me@bitbucket.org/acme/shop.git', 'git@bitbucket.org:acme/shop.git']) assert.deepEqual(parseRepoLink(l), { workspace: 'acme', repository: 'shop' }, l);
  for (const l of ['https://github.com/acme/shop', 'https://evil.com/bitbucket.org/a/b', 'shop', '']) assert.equal(parseRepoLink(l), null, l);
  const dir = tmpDir(t);
  assert.equal(needsRepo(dir, cloud), true); assert.equal(needsRepo(dir, {}), false);
  write(dir, '.git/HEAD', 'x'); assert.equal(needsRepo(path.join(dir), cloud), false);
});

test('setup: without a config file the project\'s own checks are used', (t) => {
  const dir = tmpDir(t);
  assert.equal(loadConfig(dir).source, null);
  write(dir, 'package.json', { scripts: { test: 'x', start: 'y' } }); write(dir, 'apps/web/package.json', { scripts: { lint: 'x', typecheck: 'x' } });
  const { config: c, source } = loadConfig(dir);
  assert.equal(source, 'detected');
  assert.deepEqual(Object.entries(c.verify.workspaces).map(([k, w]) => [k, w.steps.map((x) => x.name)]), [['root', ['test']], ['apps/web', ['typecheck', 'lint']]]);
});
