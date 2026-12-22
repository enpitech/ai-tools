// What the hooks decide. Pure functions: everything they need comes in through `ctx`, so they are
// tested without Claude Code. Each returns { decision: 'allow' | 'deny' | 'ask', message? }.
//
// ctx = { config, projectDir, cwd, kitDir, planRead: { exists, plan, error }, state,
//         branchOf(dir) -> string|null, aliasOf(dir, name) -> string|null, pushMapped(dir) -> boolean,
//         doneProblems() -> [] }
import path from 'node:path';
import { relPath, matchesAny, isInside, CONFIG_NAMES } from './config.mjs';
import { checkPlan, allowedPaths } from './plan.mjs';

const ALLOW = { decision: 'allow' };
const deny = (why, next) => ({ decision: 'deny', message: `Blocked by the factory rules. ${why}${next ? `\nWhat to do instead: ${next}` : ''}` });

// ---- reading a shell command (best effort; the diff check in plan-check is the real net) --------

/** Splits a command line into simple commands, each a list of words (quotes removed). */
export function splitCommand(command) {
  const segments = [];
  let words = [], word = '', quote = null, has = false;
  const endWord = () => { if (has) words.push(word); word = ''; has = false; };
  const endSeg = () => { endWord(); if (words.length) segments.push(words); words = []; };
  const s = String(command || '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) { if (c === quote) quote = null; else word += c; continue; }
    if (c === '"' || c === "'") { quote = c; has = true; continue; }
    if (c === '\\' && i + 1 < s.length && /["'\s;&|]/.test(s[i + 1])) { word += s[++i]; has = true; continue; }
    if (c === '&' && s[i + 1] === '>') { endWord(); continue; } // &> file
    if (c === '\n' || c === ';' || c === '|' || c === '&' || c === '(' || c === ')') { endSeg(); continue; }
    if (c === '>') {
      if (/^\d+$/.test(word)) { word = ''; has = false; } // the 2 of 2>
      endWord(); words.push('>');
      while ('>|&'.includes(s[i + 1] || ' ')) i++; // >>  >|  >&
      continue;
    }
    if (/\s/.test(c)) { endWord(); continue; }
    word += c; has = true;
  }
  endSeg();
  return segments;
}

const baseName = (w) => String(w).replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');

/** Drops `VAR=x`, `sudo`, `npx` and friends from the front, so the real program comes first. */
function program(words) {
  let w = [...words];
  while (w.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]) || ['sudo', 'command', 'time', 'env', 'call', 'start'].includes(baseName(w[0])))) w.shift();
  if (w.length > 1 && ['npx', 'pnpx', 'bunx'].includes(baseName(w[0]))) {
    w.shift();
    while (w.length && w[0].startsWith('-')) w.shift();
  }
  if (!w.length) return null;
  return { name: baseName(w[0]).replace(/@.*$/, ''), args: w.slice(1) };
}

function gitCall(args) {
  let dir = null, i = 0, odd = false; // odd = options that change what git does or where
  for (; i < args.length; i++) {
    const a = args[i];
    if (a === '-C') { dir = args[++i]; continue; }
    if (['-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env', '--super-prefix', '--attr-source'].includes(a)) { i++; odd = true; continue; }
    if (a.startsWith('-')) { if (!['--no-pager', '-P', '--paginate', '-p'].includes(a)) odd = true; continue; }
    break;
  }
  return { sub: (args[i] || '').toLowerCase(), rest: args.slice(i + 1), dir, odd };
}

// Settings that change where a push goes, what a command means, or which checks run.
const GIT_SETTINGS = /^(alias|remote|push|url|include|includeif)\.|^branch\..*\.(merge|remote|pushremote)$|^core\.(hookspath|worktree|sshcommand)$/i;
function changesGitSettings(rest) {
  const flags = rest.filter((a) => a.startsWith('-')), plain = rest.filter((a) => !a.startsWith('-'));
  const verb = ['set', 'unset', 'get', 'list', 'edit', 'rename-section', 'remove-section'].includes(plain[0]) ? plain.shift() : null;
  if (verb === 'get' || verb === 'list' || flags.some((a) => /^(--get|--list|-l$)/.test(a))) return false;
  const editing = ['edit', 'rename-section', 'remove-section'].includes(verb) || flags.some((a) => /^(-e|--edit|--rename-section|--remove-section)$/.test(a));
  const writing = verb || plain.length > 1 || flags.some((a) => /^--(unset|add|replace)/.test(a));
  return editing || Boolean(writing && plain.some((a) => GIT_SETTINGS.test(a)));
}
const GIT_ENV = /^GIT_(?!PAGER=|EDITOR=|TERMINAL_PROMPT=|AUTHOR_|COMMITTER_)\w*=/i;
const REMOVES = ['rm', 'rmdir', 'rd', 'del', 'erase', 'remove-item'];
const MOVES = ['mv', 'move', 'ren', 'rename', 'move-item', 'rename-item'];
const COPIES = ['cp', 'copy', 'copy-item'];
const SHELLS = ['bash', 'sh', 'zsh', 'dash'];

const setsAlias = (args) => args.some((a) => /^alias\./i.test(a));
const COMMIT_LIKE = ['commit', 'merge', 'rebase', 'cherry-pick', 'revert', 'am'];
const WRITE_VERBS = ['rm', 'mv', 'cp', 'tee', 'touch', 'truncate', 'chmod', 'del', 'erase', 'move', 'copy', 'ren', 'rename', 'rmdir', 'rd',
  'remove-item', 'move-item', 'copy-item', 'rename-item', 'set-content', 'add-content', 'out-file', 'new-item', 'clear-content'];
const PM_CHANGES = {
  npm: ['uninstall', 'remove', 'rm', 'un', 'update', 'up', 'upgrade', 'dedupe', 'prune', 'version', 'link'],
  pnpm: ['add', 'remove', 'rm', 'uninstall', 'update', 'up', 'upgrade', 'dedupe', 'link'],
  yarn: ['add', 'remove', 'upgrade', 'up', 'dedupe', 'link'],
  bun: ['add', 'remove', 'update', 'link'],
};

export function decideBash(command, ctx) {
  if (ctx.engaged === false) return ALLOW;
  const { config, projectDir } = ctx;
  const plan = ctx.planRead && ctx.planRead.plan;
  const allowed = plan ? allowedPaths(plan, ctx.state) : [];
  const stateName = path.basename(config.stateFile);
  if (String(command || '').includes(stateName)) {
    return deny(`The file ${stateName} records the person's replies and belongs to the gates.`, 'leave it alone; if a gate is wrong, tell the person.');
  }

  if (/pullrequests\/\d+\/(merge|approve)/.test(String(command || ''))) return deny('Agents never approve or merge a pull request.', 'tell the person it is ready; a developer merges it.');

  let dir = ctx.cwd || projectDir;
  let switchedTo = null; // a branch this same command line moved to
  let before = 0; // commands before this one, other than cd: any of them could change the branch
  for (const all of splitCommand(command)) {
    // Files written with > are checked first, whatever the program is.
    const words = [], redirectTargets = [];
    for (let i = 0; i < all.length; i++) { if (all[i] === '>') { if (all[i + 1]) redirectTargets.push(all[++i]); } else words.push(all[i]); }
    const written = protectedHit(redirectTargets, dir);
    if (written) return written;
    const p = program(words);
    const front = words.slice(0, p ? words.length - p.args.length : words.length); // VAR=x before the program
    if ([...front, ...(p && ['export', 'declare', 'typeset', 'set', 'setx'].includes(p.name) ? p.args : [])].some((w) => GIT_ENV.test(w))) return deny('Git is not redirected with GIT_ variables here.', 'run the plain git command in the right folder.');
    if (!p) { before++; continue; }

    if (!['cd', 'pushd', 'set-location'].includes(p.name)) before++;

    if (SHELLS.includes(p.name) || p.name === 'eval') {
      const at = p.args.findIndex((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
      if (p.name !== 'eval' && at < 0) {
        // Only the plain form "bash script.sh" is understood; options before the file are not.
        const file = p.args[0] && /^([A-Za-z]:\\[\w.\\ -]+|[\w./: @][\w./: @+-]*)$/.test(p.args[0]) ? path.posix.resolve(dir.replace(/\\/g, '/'), p.args[0].replace(/\\/g, '/')) : null;
        if (p.args[0] === '--version' || (file && !p.args.some((a) => a.includes('<')) && !/^\/(dev|proc)(\/|$)/i.test(file))) continue;
        return deny('Commands are not piped into a shell.', 'run them directly.');
      }
      const inner = p.name === 'eval' ? p.args.join(' ') : p.args[at + 1];
      if (!inner || /^[-+]/.test(inner)) return deny('This command cannot be read.', 'run it directly, without a shell around it.');
      // Git inside another shell could change the branch or folder unseen, so it is always run directly.
      if (/\bgit\b/i.test(inner) || (p.name === 'eval' && /\b(cd|pushd|popd)\b/.test(inner))) return deny('Git is not run inside another shell.', 'run the git command directly.');
      const r = decideBash(inner, { ...ctx, cwd: dir });
      if (r.decision !== 'allow') return r;
      continue;
    }

    if (p.name === 'cd' || p.name === 'pushd' || p.name === 'set-location') {
      if (p.args[0]) { dir = path.resolve(dir, p.args.find((a) => !a.startsWith('-') && a !== '/d') || '.'); switchedTo = null; }
      continue;
    }

    if (p.name === 'git') {
      const g = gitCall(p.args);
      const gitDir = g.dir ? path.resolve(dir, g.dir) : dir;
      if (g.odd && setsAlias(p.args)) return deny('Git aliases set on the command line are not used here.', 'write the git command itself.');
      if (ctx.aliasOf && g.sub && ctx.aliasOf(gitDir, g.sub)) return deny(`"git ${g.sub}" is a shortcut set on this computer.`, 'write the full git command.');
      if (g.sub === 'push') {
        if (config.push === 'feature-branch') {
          if (before > 1 || /[$`]/.test(String(command))) return deny('A push is not combined with other commands before it.', 'run git push -u origin HEAD as its own command.');
          // Only one plain form is understood, so nothing can be hidden in another one.
          const branch = ctx.branchOf ? ctx.branchOf(gitDir) : null;
          const full = `HEAD:refs/heads/${branch}`; // names the target itself, so no setting can change it
          const args = g.rest.filter((a) => !a.startsWith('-'));
          const flags = g.rest.filter((a) => a.startsWith('-'));
          const plain = !g.odd && flags.every((a) => ['-u', '--set-upstream', '-q', '--quiet', '-v', '--verbose', '--dry-run', '-n', '--progress'].includes(a))
            && args.length === 2 && args[0] === 'origin' && (args[1] === 'HEAD' || args[1] === branch || args[1] === full);
          if (!plain) return deny('Agents publish only their own branch, in one form.', 'use exactly: git push -u origin HEAD.');
          if (!branch || config.protectedBranches.includes(branch) || branch === config.baseBranch.replace(/^origin\//, '')) {
            return deny('This would publish directly to a shared branch.', 'publish the feature branch (git push -u origin HEAD) and open a pull request.');
          }
          if (ctx.setup && !/^factory\//.test(branch)) return deny('The branch name must start with "factory/", so the pull request check recognises it.', 'rename it: git branch -m factory/<short-name>.');
          if (args[1] !== full && ctx.pushMapped && ctx.pushMapped(gitDir)) return deny('A git setting in this repository sends pushes to another branch.', `use: git push -u origin ${full}`);
          continue;
        }
        if (config.push !== 'ask-when-done') return deny('Agents never publish the branch (git push).', 'finish the work, then tell the person the branch is ready and how to publish it.');
        const problems = ctx.doneProblems ? ctx.doneProblems() : ['the done check could not run'];
        if (problems.length) return deny(`The branch may be published only when the run passes the done check, and ${problems.length} thing(s) are still missing.`, 'run plan-check.mjs --stage done and resolve what it lists.');
        return { decision: 'ask', message: 'Every check passed. Publishing the branch (git push) needs your OK.' };
      }
      if (g.sub === 'config' && g.rest.some((a) => a === '--global' || a === '--system')) {
        return deny('Git settings for the whole computer are not changed by agents.', 'set it for this repository only (without --global), or ask the person.');
      }
      if ((g.sub === 'config' && changesGitSettings(g.rest)) || (g.sub === 'remote' && ['add', 'set-url', 'rename', 'remove', 'rm', 'set-head'].includes(g.rest.find((a) => !a.startsWith('-'))))) {
        return deny('This git setting decides where work is published or which checks run.', 'leave it as it is, or ask the person.');
      }
      if (['fetch', 'pull'].includes(g.sub)) {
        const names = g.rest.filter((a) => !a.startsWith('-'));
        if ((names[0] && !/^[\w-]+$/.test(names[0])) || names.slice(1).some((a) => a.includes(':')) || g.rest.some((a) => /^--(refmap|update-head-ok)/.test(a))) return deny('Branches are not moved by hand.', 'use git fetch origin, without an address or a destination.');
      }
      if (g.sub === 'send-pack') return deny('Agents publish only with git push.', 'use exactly: git push -u origin HEAD.');
      if (g.sub === 'update-ref' || (g.sub === 'symbolic-ref' && g.rest.filter((a) => !a.startsWith('-')).length > 1)) return deny('Branches are not moved by hand.', 'use git switch and git commit.');
      if (g.sub === 'branch') {
        const names = g.rest.filter((a) => !a.startsWith('-'));
        const change = g.rest.some((a) => /^-[a-zA-Z]*[fdDmMcC]/.test(a) || ['--force', '--delete', '--move', '--copy'].includes(a));
        if (change) {
          const here = names.length < 2 && ctx.branchOf ? ctx.branchOf(gitDir) : null;
          if ([...names, here].some((n) => n && config.protectedBranches.includes(n))) return deny('A shared branch is not moved, renamed or deleted.', 'work on your own branch (git switch -c <name>).');
        }
      }
      if (g.sub === 'checkout' || g.sub === 'switch') {

        const flag = g.rest.findIndex((a) => ['-b', '-B', '-c', '-C', '--orphan'].includes(a));
        const target = flag >= 0 ? g.rest[flag + 1] : g.rest.find((a) => !a.startsWith('-'));
        if (g.rest.includes('-') || (target && target.startsWith('@{'))) return deny('It is not clear which branch this goes to.', 'name the branch.');
        if (target && !g.rest.includes('--')) switchedTo = target;
      }
      if (COMMIT_LIKE.includes(g.sub)) {
        const branch = switchedTo || (ctx.branchOf ? ctx.branchOf(gitDir) : null);
        if (branch && config.protectedBranches.includes(branch)) {
          return deny(`This would change the shared branch "${branch}" (git ${g.sub}).`, 'create a feature branch first (git switch -c <name>) and commit there.');
        }
        if (g.sub === 'commit' && config.blockNoVerify && g.rest.some((a) => a === '--no-verify' || /^-[a-mo-zA-Z]*n[a-zA-Z]*$/.test(a))) {
          return deny("The commit skips the repository's own checks (--no-verify).", 'commit without that flag and fix what the checks report.');
        }
      }
      if (['checkout', 'restore', 'rm', 'mv'].includes(g.sub)) {
        const hit = protectedHit(g.rest, gitDir, g.sub === 'rm' ? 'remove' : g.sub === 'mv' ? 'move' : null);
        if (hit) return hit;
      }
      continue;
    }

    if (p.name === 'gh' && p.args[0] === 'pr' && p.args[1] === 'merge') {
      return deny('Agents never merge a pull request.', 'tell the person the pull request is ready; a developer merges it.');
    }

    if (PM_CHANGES[p.name]) {
      const sub = (p.args.find((a) => !a.startsWith('-')) || '').toLowerCase();
      const rest = p.args.slice(p.args.indexOf(sub) + 1).filter((a) => !a.startsWith('-'));
      const adds = ['install', 'i', 'add'].includes(sub) && (rest.length > 0 || (p.name !== 'npm' && sub === 'add'));
      const changes = adds || PM_CHANGES[p.name].includes(sub) || (sub === 'audit' && rest[0] === 'fix') || (sub === 'pkg' && ['set', 'delete'].includes(rest[0]));
      if (changes) {
        const files = ['package.json', 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml'];
        const guarded = files.some((f) => matchesAny(f, config.protectedPaths));
        if (guarded && !files.some((f) => matchesAny(f, allowed))) {
          return deny(`"${p.name} ${sub}" changes the project's packages (package.json and the lockfile). That is shared build setup.`, allowanceHelp('package.json and the lockfile'));
        }
      }
      continue;
    }

    const writes = WRITE_VERBS.includes(p.name) || (p.name === 'sed' && p.args.some((a) => /^-[a-zA-Z]*i/.test(a) || a === '--in-place'));
    const hit = writes ? protectedHit(p.args, dir, REMOVES.includes(p.name) ? 'remove' : MOVES.includes(p.name) ? 'move' : COPIES.includes(p.name) ? 'copy' : null) : null;
    if (hit) return hit;
  }
  return ALLOW;

  function protectedHit(candidates, fromDir, kind = null) {
    const target = (kind === 'move' || kind === 'copy') && candidates.map((a) => /^(?:-[a-zA-Z]*t|--t[a-z-]*=)(.+)$/.exec(a || '')).find(Boolean);
    const names = candidates.filter((a) => a && !a.startsWith('-') && a !== '>').concat(target ? [target[1]] : []);
    const whole = kind === 'move' || (kind === 'copy' && candidates.some((a) => /^(-[a-zA-Z]*[rRa]|--recursive|--archive|-recurse$)/i.test(a))); // folders too
    const abs = (a) => path.resolve(fromDir, a.replace(/\\/g, '/')); // Windows-style paths too
    const list = names.map((a, i) => ({ a, removing: kind === 'remove' || (kind === 'move' && i < names.length - 1) }));
    if (kind === 'move' || kind === 'copy') { // into a folder: the file keeps its name there
      const dest = names[names.length - 1];
      for (const src of names) for (const d of new Set([dest, names[0]])) {
        if (src === d) continue;
        const name = src.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
        const contents = name === '.' || /[\\/]$/.test(src) || candidates.some((a) => /^(-[a-zA-Z]*T|--no-t)/.test(a || '')); // the folder's files, not the folder
        const into = abs(contents ? d : `${d}/${name}`);
        const covers = (dir) => guardedFiles(ctx).some((g) => g.toLowerCase() === dir.toLowerCase() || parents(g).some((x) => x.toLowerCase() === dir.toLowerCase()));
        if (whole && (covers(into) || path.basename(abs(d)).toLowerCase() === '.claude')) return hidden();
        list.push({ a: `${d}/${name}`, removing: false });
      }
    }
    for (const { a, removing } of list) {
      const file = abs(a);
      const own = gateFile(file, ctx);
      if (own) return own;
      const guards = guardedFiles(ctx);
      const plan = path.resolve(projectDir, config.planFile);
      const touches = (hit) => guards.some(hit) || (removing && hit(plan));
      if (/[$`]/.test(a) && touches((g) => path.basename(g).toLowerCase() === a.split(/[\\/]/).pop().toLowerCase())) return hidden();
      if (/[*?[{]/.test(a)) {
        const re = globRegex(file);
        if (touches((g) => re.test(g) || (removing && parents(g).some((d) => re.test(d))))) return hidden();
      }
      if (removing && touches((g) => [g, ...parents(g)].some((d) => d.toLowerCase() === file.toLowerCase()))) {
        return deny('The plan, its proof and the gates\' files are not removed or moved during a run.', 'name only the files you need to remove; to stop the run, set the plan\'s status to "abandoned" and tell the person.');
      }
      const rel = relPath(projectDir, file);
      if (rel && matchesAny(rel, config.protectedPaths) && !matchesAny(rel, allowed)) {
        return deny(`${rel} is shared build setup (lockfiles and build configuration).`, allowanceHelp(rel));
      }
    }
    return null;
  }
  function hidden() {
    return deny('This could also change a file that belongs to the gates.', 'write out the exact file names.');
  }
}

/** Every file the gates own, for commands that name a folder or a pattern instead of a file. */
function guardedFiles({ config, projectDir, kitDir }) {
  return [config.stateFile, ...CONFIG_NAMES, '.git', 'factory.setup.json', '../factory.setup.json',
    ...(config.protectSettings ? ['.claude/settings.json', '.claude/settings.local.json'] : [])]
    .map((f) => path.resolve(projectDir, f)).concat(kitDir ? [path.resolve(kitDir)] : []);
}
function parents(file) {
  const out = [];
  for (let d = path.dirname(file); ; d = path.dirname(d)) { out.push(d); if (path.dirname(d) === d) return out; }
}
function globRegex(file) {
  const sep = '[^\\\\/]*';
  const body = file.replace(/\{[^}]*\}|\[[^\]]*\]|\*+|\?|[.+^${}()|[\]\\]/g, (m) => (m === '?' ? '[^\\\\/]' : /^[*{[]./.test(m) || m === '*' ? sep : `\\${m}`));
  return new RegExp(`^${body}$`, 'i');
}

function allowanceHelp(what) {
  return `if the feature really needs it, add an entry under "allowances" in the plan file (the paths and the reason, decision: null), explain to the person in plain words what changes in ${what} and why, and wait for their reply. A developer will review that change in the pull request.`;
}

/** The gates' own files: the record of replies, the settings, the setup and the plugin itself. */
function gateFile(abs, ctx) {
  const { config, projectDir } = ctx;
  const rel = relPath(projectDir, abs);
  const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  if (same(abs, path.resolve(projectDir, config.stateFile))) {
    return deny("This file records the person's replies and belongs to the gates.", 'leave it alone; if a gate is wrong, tell the person.');
  }
  const parts = abs.split(/[\\/]/), at = parts.findIndex((x) => x.toLowerCase() === '.git');
  if (at >= 0 && parts[parts.length - 1] !== 'index.lock') return deny("Git's own folder is not edited by hand.", 'use git commands.');
  const inside = (dir) => { const r = path.relative(dir, abs); return !r.startsWith('..') && !path.isAbsolute(r); };
  const isConfig = rel && CONFIG_NAMES.some((n) => n.toLowerCase() === rel.toLowerCase());
  const isSettings = config.protectSettings && /(^|[\\/])\.claude[\\/]settings(\.local)?\.json$/i.test(abs);
  if ((ctx.kitDir && inside(ctx.kitDir)) || isConfig || isSettings || path.basename(abs).toLowerCase() === 'factory.setup.json') {
    return deny('The gates and their settings are changed only by the person who installed them.', 'if a rule is in the way, stop and tell the person which rule and why.');
  }
  return null;
}

// ---- editing a file ---------------------------------------------------------

export function decideEdit(filePath, ctx) {
  if (ctx.engaged === false) return ALLOW;
  const { config, projectDir } = ctx;
  if (!filePath) return ALLOW;
  const abs = path.resolve(ctx.cwd || projectDir, filePath);
  const rel = relPath(projectDir, abs);
  const own = gateFile(abs, ctx);
  if (own) return own;
  if (!rel) return ALLOW; // outside the repository: not this kit's business
  if (isInside(rel, path.posix.dirname(config.planFile.replace(/\\/g, '/')))) return ALLOW; // the plan and specs

  const read = ctx.planRead || { exists: false };
  if (matchesAny(rel, config.protectedPaths)) {
    const allowed = read.plan ? allowedPaths(read.plan, ctx.state) : [];
    if (!matchesAny(rel, allowed)) return deny(`${rel} is shared build setup (lockfiles and build configuration).`, allowanceHelp(rel));
  }
  if (read.exists && read.error) return deny(read.error, `repair ${config.planFile} first.`);
  if (read.exists && read.plan.status === 'active') {
    const problems = checkPlan(read.plan, 'build', { state: ctx.state, config, projectDir, skipScopedGaps: true });
    if (problems.length) {
      return deny(`No code is written before the plan is complete and the person has answered the open questions. Missing:\n${list(problems)}`,
        `finish the plan in ${config.planFile}, ask the person, and wait for the reply. Files in the specs folder can still be edited.`);
    }
  }
  return ALLOW;
}

// ---- starting the build workflow ---------------------------------------------

/** The list the build workflow works from. It must be the plan's own list, nothing left out. */
export function workflowArgs(plan, mode) {
  return {
    mode,
    milestones: plan.milestones.map((m) => ({ id: m.id, title: m.title, status: m.status, criteria: m.criteria.filter((c) => !c.waiver).map((c) => c.id) })),
    openIssues: plan.issues.filter((i) => i.status === 'open').map((i) => ({ id: i.id, text: i.text })),
  };
}

export function decideWorkflow(input, ctx) {
  const read = ctx.planRead || { exists: false };
  const name = String(input.name || '').split(':').pop();
  const active = read.exists && read.plan && read.plan.status === 'active';
  if (ctx.setupReady === false && /^factory-/.test(name)) return deny('This machine is not connected to the code yet.', 'use the skill enpitech:factory-setup and guide the person through it.');
  if (name !== 'factory-build') {
    if (active && (input.script || input.scriptPath) && !input.resumeFromRunId) {
      return deny('A factory run is active, so work goes through the factory\'s own workflows, not a script written on the spot.', 'start the workflow "factory-build" with the arguments printed by plan-check.mjs --args build.');
    }
    return ALLOW;
  }
  if (!read.exists) return deny('There is no plan file yet.', 'run the planning workflow first.');
  if (read.error) return deny(read.error, `repair ${ctx.config.planFile} first.`);
  if (!active) return deny(`This run is marked "${read.plan.status}".`, 'start a new plan for new work.');
  const branch = ctx.branchOf ? ctx.branchOf(ctx.projectDir) : null;
  if (!branch || ctx.config.protectedBranches.includes(branch)) return deny('The build needs its own feature branch.', 'create one first (git switch -c <name>).');
  if (ctx.setup && !/^factory\//.test(branch)) return deny('The branch name must start with "factory/", so the pull request check recognises it.', 'rename it: git branch -m factory/<short-name>.');
  const problems = checkPlan(read.plan, 'build', { state: ctx.state, config: ctx.config, projectDir: ctx.projectDir, skipScopedGaps: true });
  if (problems.length) return deny(`The build starts only after the plan is complete and the person has answered. Missing:\n${list(problems)}`, 'ask the person the open questions in plain language and wait for the reply.');
  const mode = input.args && input.args.mode;
  if (!['build', 'fix'].includes(mode) || JSON.stringify(sortKeys(input.args)) !== JSON.stringify(sortKeys(workflowArgs(read.plan, mode)))) {
    return deny('The list given to the build is not the plan\'s own list of milestones and criteria.', 'run plan-check.mjs --args build (or --args fix) and pass its output unchanged, as an object.');
  }
  return ALLOW;
}
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}

// ---- starting a subagent ----------------------------------------------------

export function decideAgent(toolInput, ctx) {
  const { config, projectDir } = ctx;
  const type = String((toolInput && toolInput.subagent_type) || 'general-purpose');
  const short = type.split(':').pop();
  const isDev = config.agents.developer.includes(short);
  const early = config.agents.allowedBeforeBuild.includes(short);
  const read = ctx.planRead || { exists: false };

  if (!read.exists) {
    return isDev ? deny('There is no plan file yet, so a developer agent has nothing to build against.', `write ${config.planFile} first (see the factory skill, Phase 2).`) : ALLOW;
  }
  if (read.error) return early ? ALLOW : deny(read.error, `repair ${config.planFile} first.`);
  const plan = read.plan;
  if (plan.status !== 'active') return isDev ? deny(`This run is marked "${plan.status}".`, 'start a new plan for new work.') : ALLOW;

  if (!isDev) {
    if (early) return ALLOW;
    const problems = checkPlan(plan, 'build', { state: ctx.state, config, projectDir, skipScopedGaps: true });
    if (!problems.length) return ALLOW;
    return deny(`Until the plan is complete and the person has answered the open questions, only research and review agents may start (${config.agents.allowedBeforeBuild.join(', ')}). Missing:\n${list(problems)}`,
      'ask the person the open questions in plain language, each with a suggested answer, and wait for the reply.');
  }

  const text = `${toolInput.description || ''}\n${toolInput.prompt || ''}`;
  const named = plan.milestones && Array.isArray(plan.milestones)
    ? plan.milestones.map((m) => m && m.id).filter((id) => id && new RegExp(`\\b${id}\\b`).test(text)) : [];
  if (named.length !== 1) {
    return deny(`A developer agent builds exactly one milestone, and its prompt must name it (found: ${named.length ? named.join(', ') : 'none'}).`, 'start the agent with a prompt that names one milestone id from the plan, for example "build milestone M2".');
  }
  const branch = ctx.branchOf ? ctx.branchOf(projectDir) : null;
  if (branch && config.protectedBranches.includes(branch)) {
    return deny(`The repository is on the shared branch "${branch}".`, 'create the feature branch first (Phase 0), then start the developer agent.');
  }
  const problems = checkPlan(plan, 'build', { state: ctx.state, config, projectDir, forMilestone: named[0] });
  if (problems.length) {
    return deny(`Developer agents start only after the plan is complete and the person has answered the open questions. Missing:\n${list(problems)}`,
      'ask the person the open questions in plain language, each with a suggested answer, and wait for the reply.');
  }
  return ALLOW;
}

function list(problems) {
  const shown = problems.slice(0, 8).map((p) => `- ${p.message}`);
  if (problems.length > 8) shown.push(`- ...and ${problems.length - 8} more (run plan-check.mjs --stage build).`);
  return shown.join('\n');
}
