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
}

export function git(repo: string, args: string[], input?: string) {
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete env[k];
  const r = spawnSync('git', ['-C', repo, ...args], { env, input, timeout: 20_000, maxBuffer: 1 << 28 });
  return { ok: r.status === 0, out: r.stdout?.toString('utf8') ?? '', raw: r.stdout, err: r.stderr?.toString('utf8').trim() ?? '' };
}

export function gitOut(repo: string, args: string[]): string {
  const r = git(repo, args);
  if (!r.ok) throw new Error(`git ${args.join(' ')}: ${r.err}`);
  return r.out.replace(/\n$/, '');
}

/** The one folder every worktree of a repository shares. */
export const commonDir = (repo: string) => resolve(repo, gitOut(repo, ['rev-parse', '--git-common-dir']));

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

/**
 * The settings that govern `commit`. They come from the branch whose own settings
 * name it, else from `dev`. A branch that already holds the commit is the change
 * itself, so it has no say.
 */
export function readSettings(repo: string, commit: string): Settings {
  const all = branches(repo);
  const names = [...all.keys()];
  const texts = settingsFiles(repo, names.map((n) => all.get(n)!));
  const named = names.filter(
    (n, i) => parse(texts[i])?.['lands'] === n && !git(repo, ['merge-base', '--is-ancestor', commit, all.get(n)!]).ok,
  );
  const refused = named.find((n) => n === 'main' || n === 'master');
  if (refused) throw new Error(`the settings on ${refused} name it as the landing branch; main and master are refused`);
  if (named.length > 1) throw new Error(`more than one branch names itself as the landing branch: ${named.join(', ')}`);

  const lands = named[0] ?? 'dev';
  const ref = all.get(lands);
  if (!ref) throw new Error(`there is no ${lands} branch, here or on origin, and no other branch's settings name itself`);
  const text = texts[names.indexOf(lands)];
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
  return {
    lands,
    ref,
    since: typeof since === 'string' && since ? since : null,
    risky: risky as Record<string, string>,
  };
}

/** `**` crosses folders, `*` stays inside one. */
export function globMatch(pattern: string, path: string): boolean {
  const source = pattern
    .split(/(\*\*\/|\*\*|\*)/)
    .map((p) => (p === '**/' ? '(?:.*/)?' : p === '**' ? '.*' : p === '*' ? '[^/]*' : p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')))
    .join('');
  return new RegExp(`^${source}$`).test(path);
}

/** Every path the range touches. A moved file counts under both names. */
export function filesIn(repo: string, start: string, commit: string): string[] {
  return gitOut(repo, ['diff', '--no-renames', '--name-only', '-z', start, commit]).split('\0').filter(Boolean);
}

/** The named risks that call for a second reviewer. Empty when nothing names one. */
export function namedRisks(files: string[], settings: Settings): string[] {
  const risks = Object.entries(settings.risky)
    .filter(([pattern]) => files.some((f) => globMatch(pattern, f)))
    .map(([, risk]) => risk);
  const checks = ['.github/**', '.claude/**', 'scripts/check.sh', SETTINGS_PATH];
  if (files.some((f) => checks.some((p) => globMatch(p, f)))) risks.push('a change to the checks');
  return [...new Set(risks)];
}

/** 20 or more changed lines outside docs, no decision file, in a repository that keeps them. */
export function needsReason(repo: string, start: string, commit: string, settings: Settings): boolean {
  if (!git(repo, ['cat-file', '-e', `${settings.ref}:${DECISIONS}`]).ok) return false;
  if (filesIn(repo, start, commit).some((f) => f.startsWith(`${DECISIONS}/`))) return false;
  let lines = 0;
  for (const row of gitOut(repo, ['diff', '--no-renames', '--numstat', '-z', start, commit]).split('\0')) {
    const [added, removed, path] = row.split('\t');
    if (!path || path.startsWith('docs/') || /\.mdx?$/.test(path)) continue;
    lines += (Number(added) || 0) + (Number(removed) || 0);
  }
  return lines >= 20;
}
