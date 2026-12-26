// What clud-bug reads from git: the settings, the files in a range, and who has to review them.

import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

export const SETTINGS_PATH = '.claude/skills/.clud-bug.json';
const DECISIONS = 'docs/decisions-branches';

export interface Settings {
  lands: string;
  /** The full ref: the landing branch as GitHub has it, or the local one if it was never pushed. */
  ref: string;
  since: string | null;
  risky: Record<string, string>;
  /** The landing branch's own file is broken, and these come from the change that mends it. */
  repairs?: true;
}

export const REPAIRS = (lands: string) =>
  `the settings file on ${lands} can't be read. This change repairs it, so it is judged by the settings in the change.`;

/** Git didn't finish, so it gave no answer: not a yes and not a no. */
export class GitStopped extends Error {}

export function git(repo: string, args: string[], input?: string) {
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_EXTERNAL_DIFF', 'GIT_DIFF_OPTS']) delete env[k];
  env['GIT_NO_REPLACE_OBJECTS'] = '1';
  // A fetch waits on the network. The rest are local, and the hook that runs them has 30 seconds in all.
  const seconds = args[0] === 'fetch' ? 300 : 20;
  const r = spawnSync('git', ['-C', repo, ...args], { env, input, timeout: seconds * 1000, maxBuffer: 1 << 28 });
  const late = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
  if (late || r.status === null) {
    const why = late ? `was stopped after ${seconds} seconds` : r.signal && !r.error ? `was stopped by ${r.signal}` : `could not run: ${r.error?.message}`;
    throw new GitStopped(`git ${args.join(' ')} ${why}`);
  }
  return { ok: r.status === 0, out: r.stdout?.toString('utf8') ?? '', raw: r.stdout, err: r.stderr?.toString('utf8').trim() ?? '' };
}

export function gitOut(repo: string, args: string[]): string {
  const r = git(repo, args);
  if (!r.ok) throw new Error(`git ${args.join(' ')}: ${r.err}`);
  return r.out.replace(/\n$/, '');
}

/**
 * Brings `what` from origin, and with nothing named, its branches. Whatever a person's settings add or prune,
 * it touches no ref but origin's copies of branches. A copy of a branch deleted there goes: it could still name
 * itself the landing branch.
 */
export function fetch(repo: string, what = '+refs/heads/*:refs/remotes/origin/*'): void {
  const only = ['--prune', '--no-prune-tags', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--refmap='];
  const r = git(repo, ['fetch', '--quiet', ...only, 'origin', what]);
  if (!r.ok) throw new Error(`git fetch: ${r.err}`);
}

const commonDirs = new Map<string, string>();
/** The one folder every worktree of a repository shares. Asked once for each run: every saved file needs it. */
export function commonDir(repo: string): string {
  const dir = commonDirs.get(repo) ?? resolve(repo, gitOut(repo, ['rev-parse', '--git-common-dir']));
  commonDirs.set(repo, dir);
  return dir;
}

/** Each branch by name: origin's copy if there is one, else the local one. */
function branches(repo: string): Map<string, string> {
  const refs = gitOut(repo, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin']);
  const found = new Map<string, string>();
  // refs/heads sorts first, so origin's copy replaces the local one.
  for (const ref of refs.split('\n').filter(Boolean)) {
    const name = ref.replace(/^refs\/(heads|remotes\/origin)\//, '');
    if (name !== 'HEAD') found.set(name, ref);
  }
  return found;
}

/** The settings file on each ref, read in one git call. Null where there is none. */
function settingsFiles(repo: string, refs: string[]): (string | null)[] {
  if (!refs.length) return [];
  const r = git(repo, ['cat-file', '--batch'], refs.map((ref) => `${ref}:${SETTINGS_PATH}\n`).join(''));
  if (!r.ok) throw new Error(`git cat-file: ${r.err}`);
  let at = 0;
  return refs.map(() => {
    const eol = r.raw.indexOf(10, at);
    const header = r.raw.subarray(at, eol).toString('utf8');
    at = eol + 1;
    if (header.endsWith(' missing')) return null;
    const size = Number(header.split(' ')[2]);
    const body = r.raw.subarray(at, at + size).toString('utf8');
    at += size + 1;
    return body;
  });
}

function parse(text: string | null | undefined): Record<string, unknown> | null {
  if (text == null) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** The branches whose own settings name them, leaving out any that already holds `commit`. */
function naming(repo: string, commit: string, all: Map<string, string>, texts: (string | null)[]): string[] {
  return [...all.keys()].filter((n, i) => parse(texts[i])?.['lands'] === n && !isAncestor(repo, commit, all.get(n)!));
}

/** A branch other than `dev` that names itself the landing branch. */
export function namedBesideDev(repo: string, commit: string): string | undefined {
  const all = branches(repo);
  return naming(repo, commit, all, settingsFiles(repo, [...all.values()])).find((n) => !['dev', 'main', 'master'].includes(n));
}

/** Whether some branch is a landing branch already, or has a file that can't be read and may make it one. */
function hasLanding(all: Map<string, string>, texts: (string | null)[]): boolean {
  return [...all.keys()].some((name, i) => {
    const file = parse(texts[i]);
    if (!file) return texts[i] != null;
    return file['lands'] === name || (name === 'dev' && file['lands'] === undefined && !!file['since']);
  });
}

/**
 * The settings for the change that switches on a repository's first landing branch, when that isn't
 * `dev`: nothing on the branch names it yet. It counts as not switched on, so it takes 2 reviewers.
 * Null for every other change, and always where there is a landing branch already.
 */
function switchingOn(repo: string, all: Map<string, string>, texts: (string | null)[], commit: string, branch: unknown): Settings | null {
  if (typeof branch !== 'string' || ['dev', 'main', 'master'].includes(branch)) return null;
  const ref = all.get(branch);
  if (!ref || hasLanding(all, texts) || parse(changedFile(repo, ref, commit))?.['lands'] !== branch) return null;
  return { lands: branch, ref, since: null, risky: {} };
}

/**
 * The settings file as `commit` changes it from where it left `ref`, or null: a copy it never touched mends nothing.
 * Where the 2 merged each other it left `ref` more than once, and a copy from any of those times is untouched too.
 */
function changedFile(repo: string, ref: string | undefined, commit: string): string | null {
  const bases = ref ? git(repo, ['merge-base', '--all', ref, commit]).out.split('\n').filter(Boolean) : [];
  if (!bases.length) return null;
  const [mine, ...before] = settingsFiles(repo, [commit, ...bases]);
  return before.includes(mine!) ? null : mine!;
}

/**
 * The settings that govern `commit`. They come from the branch whose own settings
 * name it, else from `dev`. A branch that already holds the commit is the change
 * itself, so it has no say.
 */
export function readSettings(repo: string, commit: string): Settings {
  const all = branches(repo);
  const names = [...all.keys()];
  const texts = settingsFiles(repo, names.map((n) => all.get(n)!));
  const named = naming(repo, commit, all, texts);
  // A settings file that can't be read might have named its branch, so `dev` is no safe answer.
  const broken = names.filter((n, i) => texts[i] != null && !parse(texts[i]) && !isAncestor(repo, commit, all.get(n)!));
  if (!named.length && broken.length) {
    // The change may be the one that mends the only broken file.
    const branch = broken.length === 1 ? broken[0]! : '';
    const mine = changedFile(repo, all.get(branch), commit);
    const file = parse(mine);
    if (!file || (file['lands'] ?? 'dev') !== branch || branch === 'main' || branch === 'master') {
      throw new Error(`can't read ${SETTINGS_PATH} on ${broken.join(', ')}: it is not a JSON object`);
    }
    return { ...toSettings(branch, all.get(branch)!, mine), repairs: true };
  }
  const refused = named.find((n) => n === 'main' || n === 'master');
  if (refused) throw new Error(`the settings on ${refused} name it as the landing branch; main and master are refused`);
  if (named.length > 1) throw new Error(`more than one branch names itself as the landing branch: ${named.join(', ')}`);

  if (!named.length) {
    const first = switchingOn(repo, all, texts, commit, parse(settingsFiles(repo, [commit])[0])?.['lands']);
    if (first) return first;
  }

  const lands = named[0] ?? 'dev';
  const ref = all.get(lands);
  if (!ref) throw new Error(`there is no ${lands} branch, here or on origin, and no other branch's settings name itself`);
  return mended(lands, ref, texts[names.indexOf(lands)], changedFile(repo, ref, commit));
}

/** `lands`'s own settings, or, where that file is broken and the change's isn't, the change's. */
function mended(lands: string, ref: string, theirs: string | null | undefined, mine: string | null | undefined): Settings {
  try {
    return toSettings(lands, ref, theirs);
  } catch (e) {
    if (!parse(mine) || mine === theirs) throw e;
  }
  return { ...toSettings(lands, ref, mine), repairs: true };
}

/** The settings file's text as the settings of `lands`, the branch it was read from. */
function toSettings(lands: string, ref: string, text: string | null | undefined): Settings {
  const file = parse(text);
  if (text != null && !file) throw new Error(`${SETTINGS_PATH} on ${lands} is not a JSON object`);
  if (file?.['lands'] !== undefined && file['lands'] !== lands) {
    throw new Error(`${lands}'s settings name ${String(file['lands'])}, whose own settings don't name it`);
  }
  const risky = file?.['risky'] ?? {};
  if (typeof risky !== 'object' || Array.isArray(risky) || Object.values(risky as object).some((v) => typeof v !== 'string')) {
    throw new Error(`"risky" in ${SETTINGS_PATH} on ${lands} must map each path to its risk in words`);
  }
  const since = file?.['since'];
  return { lands, ref, since: typeof since === 'string' && since ? since : null, risky: risky as Record<string, string> };
}

/** `branch` as a landing branch, by its own settings on origin. Throws when it isn't one. */
export function settingsOf(repo: string, branch: string, commit?: string): Settings {
  if (branch === 'main' || branch === 'master') throw new Error('main and master are refused');
  const ref = `refs/remotes/origin/${branch}`;
  const [text] = settingsFiles(repo, [ref]);
  const mine = commit ? changedFile(repo, ref, commit) : null;
  const mends = text != null && !parse(text) && parse(mine)?.['lands'] === branch;
  if (branch !== 'dev' && parse(text)?.['lands'] !== branch && !mends) {
    const all = branches(repo);
    const first = commit ? switchingOn(repo, all, settingsFiles(repo, [...all.values()]), commit, branch) : null;
    if (first) return first;
    throw new Error(`its settings don't name it`);
  }
  return mended(branch, ref, text, mine);
}

/** What is wrong with the settings file a change to `lands` leaves behind, or null. */
export function wrongSettings(repo: string, lands: string, commit: string): string | null {
  const [text] = settingsFiles(repo, [commit]);
  if (text == null) return lands === 'dev' ? null : `it removes the file, so ${lands} would stop being the landing branch`;
  const file = parse(text);
  if (!file) return 'it is not a JSON object';
  const named = String(file['lands'] ?? 'dev');
  if (named !== lands) return `it would name ${named}, not ${lands}, as the landing branch`;
  try {
    toSettings(lands, '', text);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

/** The landing branches that are switched on, as the local clone has them. */
export function switchedOn(repo: string): Settings[] {
  const all = [...branches(repo)].filter(([name]) => name !== 'main' && name !== 'master');
  const texts = settingsFiles(repo, all.map(([, ref]) => ref));
  const found = all.flatMap(([name, ref], i) => {
    const file = parse(texts[i]);
    const names = file?.['lands'] === name || (name === 'dev' && file?.['lands'] === undefined);
    return names && typeof file?.['since'] === 'string' && file['since'] ? [toSettings(name, ref, texts[i])] : [];
  });
  const dev = all.findIndex(([name]) => name === 'dev');
  if (!found.length && texts[dev] != null && !parse(texts[dev])) throw new Error(`can't read ${SETTINGS_PATH} on dev`);
  return found;
}

/** The top of the working tree clud-bug was run in. */
export function topLevel(): string {
  const top = git(process.cwd(), ['rev-parse', '--show-toplevel']);
  if (!top.ok) throw new Error('not in a git repository');
  return top.out.replace(/\n$/, '');
}

export const isAncestor = (repo: string, a: string, b: string) => git(repo, ['merge-base', '--is-ancestor', a, b]).ok;

/** `**` crosses folders, `*` stays inside one. */
export function globMatch(pattern: string, path: string): boolean {
  const source = pattern
    .split(/(\*\*\/|\*\*|\*)/)
    .map((p) => (p === '**/' ? '(?:.*/)?' : p === '**' ? '.*' : p === '*' ? '[^/]*' : p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')))
    .join('');
  return new RegExp(`^${source}$`).test(path);
}

/** `git diff` with everything a person's own settings could use to hide or reshape a change switched off. */
export const diffArgs = (...rest: string[]) => [
  '--no-replace-objects', '-c', 'core.quotePath=false', '-c', 'core.attributesFile=/dev/null', 'diff',
  '--no-renames', '--ignore-submodules=none', '--submodule=short', '--no-ext-diff', '--no-textconv', '--no-relative',
  '--no-color', '--src-prefix=a/', '--dst-prefix=b/', '-U3', '-O/dev/null', ...rest,
];

/** Every path the range touches. A moved file counts under both names. */
export function filesIn(repo: string, start: string, commit: string): string[] {
  return gitOut(repo, diffArgs('--name-only', '-z', start, commit)).split('\0').filter(Boolean);
}

/**
 * What a review of `commit` covers: the files since `before`, the commit the last look reviewed, or else since
 * the change left the landing branch, `base`. `landed` holds what those can miss: each file the landing branch
 * changed in the meantime and the change still differs on, as when a conflict was settled with our own side.
 * It is compared with `bases`, the landing branch as the change has it; what landed after that, git merges.
 * This is the 1 answer to what a change is. With no `before` and both lists empty, landing it alters nothing.
 */
export function coverage(repo: string, base: string, before: string | null, commit: string) {
  const bases = gitOut(repo, ['merge-base', '--all', base, commit]).split('\n');
  const start = before ?? bases[0]!;
  const shared = git(repo, ['merge-base', '--all', ...(before ? [base, before] : ['--octopus', ...bases])]);
  if (!shared.ok && shared.err) throw new Error(`git merge-base: ${shared.err}`);
  // With no ancestor in common, everything on the landing branch landed in the meantime.
  const from = shared.ok ? shared.out.trim().split('\n') : [gitOut(repo, ['hash-object', '-t', 'tree', '/dev/null'])];
  const landed = bases.filter((b) => !from.includes(b)).flatMap((b) => {
    const differs = new Set(filesIn(repo, b, commit));
    return from.flatMap((f) => filesIn(repo, f, b)).filter((f) => differs.has(f));
  });
  const files = filesIn(repo, start, commit);
  if (!before && !files.length && !landed.length) landed.push(...altered(repo, base, commit));
  return { start, files, landed: [...new Set(landed)].sort(), bases };
}

/** The files on `base` that merging `commit` would alter. Where git can't settle one, it is altered too. */
function altered(repo: string, base: string, commit: string): string[] {
  const made = git(repo, ['merge-tree', '--write-tree', base, commit]);
  const tree = made.out.split('\n')[0]!;
  if (!tree) throw new Error(`git merge-tree: ${made.err}`);
  return filesIn(repo, base, tree);
}

/** Whether what a review covered is still what it has to cover, worked out again as `now`. */
export const covers = (r: { start: string; files: string[]; landed: string[] }, now: ReturnType<typeof coverage>) =>
  r.start === now.start && JSON.stringify([r.files, r.landed]) === JSON.stringify([now.files, now.landed]);

/** The named risks that call for a second reviewer. Empty when nothing names one. */
export function namedRisks(files: string[], settings: Settings): string[] {
  const risks = Object.entries(settings.risky)
    // A folder's name covers everything under it, and git's paths never start with `/` or `./`.
    .filter(([pattern]) => {
      const name = pattern.replace(/^(\.?\/)+/, '').replace(/\/+$/, '');
      return files.some((f) => globMatch(name, f) || globMatch(name ? `${name}/**` : '**', f));
    })
    .map(([, risk]) => risk);
  const checks = ['.github/**', '.claude/**', 'scripts/check.sh', SETTINGS_PATH];
  if (files.some((f) => checks.some((p) => globMatch(p, f)))) risks.push('a change to the checks');
  return [...new Set(risks)];
}

/** 20 or more changed lines outside docs, no decision file, in a repository that keeps them. */
export function needsReason(repo: string, bases: string[], commit: string, settings: Settings): boolean {
  if (!git(repo, ['cat-file', '-e', `${settings.ref}:${DECISIONS}`]).ok) return false;
  // Where the change and the landing branch merged each other, any base that calls for one is enough.
  return bases.some((start) => {
    if (filesIn(repo, start, commit).some((f) => f.startsWith(`${DECISIONS}/`))) return false;
    let lines = 0;
    for (const row of gitOut(repo, diffArgs('--numstat', '-z', start, commit)).split('\0')) {
      const [added, removed, path] = row.split('\t');
      if (!path || path.startsWith('docs/') || /\.mdx?$/.test(path)) continue;
      lines += (Number(added) || 0) + (Number(removed) || 0);
    }
    return lines >= 20;
  });
}
