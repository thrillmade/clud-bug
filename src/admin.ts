// `clud-bug check` and `clud-bug init`.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { filesIn, git, gitOut, SETTINGS_PATH, switchedOn, topLevel } from './repo.js';

function fetch(repo: string): void {
  const r = git(repo, ['fetch', '--quiet', '--prune', 'origin']);
  if (!r.ok) throw new Error(`git fetch: ${r.err}`);
}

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

export function init(argv: string[]): void {
  const { values } = parseArgs({ args: argv, options: { lands: { type: 'string' } } });
  const repo = topLevel();
  const path = join(repo, SETTINGS_PATH);
  const here = settingsIn(existsSync(path) ? readFileSync(path, 'utf8') : null, 'here');
  const lands = values.lands ?? (typeof here?.['lands'] === 'string' ? here['lands'] : 'dev');
  if (lands === 'main' || lands === 'master') throw new Error('main and master are refused. Run: clud-bug init --lands <branch>');

  fetch(repo);
  const tip = git(repo, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${lands}^{commit}`]);
  if (!tip.ok) throw new Error(`origin has no ${lands} branch. Run: git push -u origin ${lands}`);
  const theirs = git(repo, ['show', `refs/remotes/origin/${lands}:${SETTINGS_PATH}`]);
  const there = settingsIn(theirs.ok ? theirs.out : null, `on ${lands}`);
  if (here?.['since'] || there?.['since']) throw new Error(`${SETTINGS_PATH} already has "since", so it is never replaced. Edit it by hand`);

  const old = here ?? there ?? {};
  const [ours, landed] = [here?.['risky'], there?.['risky']] as (Record<string, string> | undefined)[];
  const differ = ours && landed && !isDeepStrictEqual(ours, landed);
  const settings = { lands, since: tip.out.trim(), risky: { ...landed, ...ours } };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(settings, null, 2) + '\n');
  console.log(`Wrote ${SETTINGS_PATH}. Commit it and land it on ${lands}.`);
  if (differ) console.log(`"risky" differs between the file here and the one on ${lands}; kept both, this one's words where they name the same path.`);
  const dropped = Object.keys(old).filter((k) => !(k in settings));
  if (dropped.length) console.log(`Dropped from the old file: ${dropped.join(', ')}`);
}
