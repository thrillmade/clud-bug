// `clud-bug check` and `clud-bug init`.

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { hooksSetUp, machine } from './lock.js';
import { fetch, filesIn, git, gitOut, SETTINGS_PATH, switchedOn, topLevel } from './repo.js';

/** The commits on each landing branch since it switched on that changed files and have no record. */
export function check(argv: string[]): void {
  parseArgs({ args: argv, options: {} });
  const repo = topLevel();
  fetch(repo);
  const landing = switchedOn(repo);
  if (!landing.length) throw new Error('this repository is not switched on. Run: clud-bug init, then land the settings file');

  const noted = new Set(gitOut(repo, ['notes', '--ref=clud-bug', 'list']).split('\n').map((l) => l.split(' ')[1]));
  for (const { lands, ref, since } of landing) {
    const log = gitOut(repo, ['log', '--first-parent', '--format=%H%x09%h  %an  %ad  %s', '--date=short', `${since}..${ref}`, '--']);
    const missing = log.split('\n').filter(Boolean).flatMap((row) => {
      const [commit, shown] = row.split(/\t(.*)/s) as [string, string];
      return !noted.has(commit) && filesIn(repo, `${commit}^1`, commit).length ? [shown] : [];
    });
    console.log(missing.length ? `On ${lands}, with no record:\n${missing.join('\n')}` : `Every commit on ${lands} has a record.`);
    if (missing.length) process.exitCode = 1;
  }
}

function settingsIn(text: string | null, where: string): Record<string, unknown> | null {
  if (text === null) return null;
  try {
    const v = JSON.parse(text);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch {
    // Said below.
  }
  throw new Error(`${SETTINGS_PATH} ${where} is not a JSON object; fix or delete it, then run clud-bug init again`);
}

/** A project's Claude Code settings hold a hook that runs an older clud-bug. */
function oldHook(path: string): boolean {
  const commands: string[] = [];
  try {
    JSON.parse(readFileSync(path, 'utf8'), (key, value) => {
      if (key === 'command' && typeof value === 'string') commands.push(value);
      return value;
    });
  } catch {
    return false; // No file, or one that holds no hooks Claude Code can run.
  }
  // The marks older versions put in their commands. Naming clud-bug is not enough.
  return commands.some((c) => /clud-bug-(local-review|attest)\b/.test(c));
}

/** What a version before 2.0 put in the repository, each with what to do about it. */
function oldParts(repo: string): string[] {
  const found: string[] = [];
  const push = resolve(repo, gitOut(repo, ['rev-parse', '--git-path', 'hooks/pre-push']));
  if (statSync(push, { throwIfNoEntry: false })?.isFile() && readFileSync(push, 'utf8').includes('clud-bug-pre-push-review')) {
    const shown = relative(repo, push).startsWith('..') ? push : relative(repo, push);
    const theirs = existsSync(`${push}.clud-bug-chained`) ? ', then rename pre-push.clud-bug-chained back to pre-push' : '';
    found.push(`${shown}: delete it${theirs}`);
  }
  const workflows = join(repo, '.github/workflows');
  for (const file of statSync(workflows, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(workflows).sort() : []) {
    if (/^clud-bug-.*\.yml$/.test(file)) found.push(`.github/workflows/${file}: delete it`);
  }
  if (oldHook(join(repo, '.claude/settings.json'))) found.push('.claude/settings.json: delete the hook that calls clud-bug');
  return found;
}

export function init(argv: string[], on = machine()): void {
  const { values } = parseArgs({ args: argv, options: { lands: { type: 'string' } } });
  const repo = topLevel();
  const path = join(repo, SETTINGS_PATH);
  const here = settingsIn(existsSync(path) ? readFileSync(path, 'utf8') : null, 'here');
  const lands = values.lands ?? (typeof here?.['lands'] === 'string' ? here['lands'] : 'dev');
  if (lands === 'main' || lands === 'master') throw new Error('main and master are refused. Run: clud-bug init --lands <branch>');

  fetch(repo);
  const tip = git(repo, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${lands}^{commit}`]);
  if (!tip.ok) {
    // From the default branch as origin names it, and never from HEAD, so that no work in progress goes with it.
    const from = /^ref: refs\/heads\/([\w./-]+)\tHEAD$/m.exec(git(repo, ['ls-remote', '--symref', 'origin', 'HEAD']).out)?.[1];
    const make = from
      ? `Run: git push origin origin/${from}:refs/heads/${lands}`
      : `Origin doesn't say which branch is its default, so make ${lands} there yourself, from the branch that holds finished work`;
    throw new Error(`origin has no ${lands} branch. ${make}, or name the branch finished work lands on: clud-bug init --lands <branch>`);
  }
  const theirs = git(repo, ['show', `refs/remotes/origin/${lands}:${SETTINGS_PATH}`]);
  const there = settingsIn(theirs.ok ? theirs.out : null, `on ${lands}`);
  if (here?.['since'] || there?.['since']) throw new Error(`${SETTINGS_PATH} already has "since", so it is never replaced. Edit it by hand`);

  const old = here ?? there ?? {};
  const [ours, landed] = [here?.['risky'], there?.['risky']] as (Record<string, string> | undefined)[];
  const differ = ours && landed && !isDeepStrictEqual(ours, landed);
  const settings = { lands, since: tip.out.trim(), risky: { ...landed, ...ours } };
  // Looked for first, so that a failure here leaves nothing written and init can be run again.
  const left = oldParts(repo);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(settings, null, 2) + '\n');
  console.log(`Wrote ${SETTINGS_PATH}. Commit it and land it on ${lands}.`);
  if (differ) console.log(`"risky" differs between the file here and the one on ${lands}; kept both, this one's words where they name the same path.`);
  const dropped = Object.keys(old).filter((k) => !(k in settings));
  if (dropped.length) console.log(`Dropped from the old file: ${dropped.join(', ')}`);
  if (left.length) console.log(`Left by an older clud-bug, and not deleted:\n${left.map((l) => `- ${l}`).join('\n')}`);
  if (!hooksSetUp(on)) {
    const how = on.dir ? 'Run: clud-bug lock' : 'See https://github.com/thrillmade/clud-bug/blob/main/docs/review-record.md#hooks';
    console.log(`The 2 hooks aren't set up on this computer. ${how}`);
  }
}
