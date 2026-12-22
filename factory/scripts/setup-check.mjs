#!/usr/bin/env node
// Checks the setup step by step and says the ONE thing to do next. Exit 0 = ready.
//   --repo <link>   remember which Bitbucket repository to work on
//   --base <name>   its main branch, when that is not "main"
//   --mobile        the product is a mobile app
import { projectDirFrom } from '../lib/config.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { readSetup, checkSetup, markSetup, parseRepoLink, needsRepo, isGithubLink, SETUP_FILE } from '../lib/setup.mjs';

const start = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
if (process.argv.includes('--repo')) {
  if (isGithubLink(arg('--repo'))) { console.log('SETUP: NOT READY\nNext step (person): github\nThis project is on GitHub. It needs no key; start the session from the repository itself.'); process.exit(1); }
  const repo = parseRepoLink(arg('--repo'));
  if (!repo) { console.log('SETUP: NOT READY\nNext step (person): repository\nThat is not a link to a Bitbucket repository.'); process.exit(1); }
  fs.writeFileSync(path.join(start, SETUP_FILE), JSON.stringify({ ...repo, baseBranch: arg('--base') || 'main', folder: 'product', mobile: process.argv.includes('--mobile') }, null, 2) + '\n');
}
if (needsRepo(start)) { console.log('SETUP: NOT READY\nNext step (person): repository\nNo product repository is chosen yet.'); process.exit(1); }
let s;
try { s = readSetup(start); } catch (e) { console.log(`SETUP: NOT READY\nNext step (admin): ${e.message}`); process.exit(1); }
if (!s) { console.log(`SETUP: nothing to set up here; the code is in ${projectDirFrom()}.`); process.exit(0); }
const steps = checkSetup(s);
const next = steps.find((x) => !x.ok);
markSetup(s, !next);
for (const x of steps) console.log(`${x.ok ? 'OK      ' : 'MISSING '} ${x.id}`);
if (next) {
  console.log(`SETUP: NOT READY\nNext step (${next.who}): ${next.id}\n${next.say}`);
  process.exit(1);
}
console.log(`SETUP: READY\nThe product is in ${s.productDir}. Start from "${s.baseBranch}" and name the branch factory/<short-name>.${s.mobile ? '\nMobile app: do the optional "phone" step (phone-check.mjs).' : ''}`);
