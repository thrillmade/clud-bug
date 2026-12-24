// The files under <git common dir>/clud-bug/: each brief, each answer, and why an answer didn't count.

import { appendFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { commonDir, gitOut } from './repo.js';

export interface Finding {
  file: string;
  line: number | null;
  breaks: string;
  sure: string;
  blocks: boolean;
}
export interface Reason {
  status: 'written' | 'not needed' | 'missing';
  why: string;
}
export interface Earlier {
  n: number;
  status: 'fixed' | 'still open' | 'not real';
  why: string;
}
export interface Answer {
  not_checked: string[];
  findings: Finding[];
  reason: Reason | null;
  earlier: Earlier[];
}
export interface Brief {
  number: string;
  commit: string;
  start: string;
  files: string[];
  after: string | null;
  askReason: boolean;
  /** Every risk a second reviewer has been told to look at, in this review and the ones before it. */
  risks: string[];
  earlier: Finding[];
  text: string;
}
export interface Saved {
  number: string;
  agent: string | null;
  role: string | null;
  model: string | null;
  asked: string;
  report: string | null;
  answer?: Answer;
  refused?: string;
}
export type Result = 'clean' | 'findings' | 'not reviewed';

// Indented is allowed: a workflow indents every line of the brief it passes on.
const MARKER = /^([ \t]*)\[clud-bug review (cb-[0-9a-f]{6}-\d+)\] repository: (.+?)\r?$/gm;
export const marker = (number: string, repo: string) => `[clud-bug review ${number}] repository: ${repo}`;
export const markers = (text: string) =>
  [...text.matchAll(MARKER)].map((m) => ({ at: m.index, indent: m[1]!, number: m[2]!, repo: m[3]! }));
/** Any talk of a review by number, brief or not, with the repository if the same line names it. */
export const mentions = (text: string) =>
  [...text.matchAll(/clud-bug review (cb-[0-9a-f]{6}-\d+)(?:\] repository: (.+?)\r?$)?/gm)].map((m) => ({ number: m[1]!, repo: m[2] }));

/** From the marker on, with the same indent taken off every line, the message starts with the whole brief. */
export function isWhole(message: string, number: string, brief: string): boolean {
  const text = message.replace(/\r\n/g, '\n');
  const first = markers(text).find((m) => m.number === number);
  if (!first) return false;
  return text
    .slice(first.at)
    .split('\n')
    .map((l) => (l.trim() === '' ? '' : l.startsWith(first.indent) ? l.slice(first.indent.length) : '\0'))
    .join('\n')
    .startsWith(brief);
}
export const reviewOf = (number: string) => number.replace(/^(cb-[0-9a-f]{6})-\d+$/, '$1');

export const recordDir = (repo: string) => join(commonDir(repo), 'clud-bug');

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

/** Writes the whole file or nothing. With `keep`, an existing file wins and this returns false. */
export function write(dir: string, name: string, value: unknown, keep: boolean): boolean {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${name}.${process.pid}`);
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  try {
    if (keep) linkSync(tmp, join(dir, name));
    else renameSync(tmp, join(dir, name));
    return true;
  } catch (e) {
    if (keep && (e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Never throws: a line that can't be written must not cost an answer. */
export function note(dir: string, line: string): void {
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'problems.log'), `${new Date().toISOString()} ${line.replace(/\s+/g, ' ')}\n`);
  } catch {
    // Nowhere to say so.
  }
}

/** Where a line goes when no repository can be found for it. */
export const homeDir = () => join(homedir(), '.clud-bug');

export function problems(repo: string): string[] {
  return [homeDir(), recordDir(repo)].flatMap((dir) => {
    try {
      return readFileSync(join(dir, 'problems.log'), 'utf8').split('\n').filter(Boolean);
    } catch {
      return [];
    }
  });
}

export const readBrief = (repo: string, number: string) => readJson<Brief>(join(recordDir(repo), `${number}.brief.json`));

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The JSON block the report ends with, checked against what this brief asked. Throws the reason. */
export function parseAnswer(report: string, brief: Brief): Answer {
  const text = report.trim();
  // Each ```json block, from its opening line to the next closing one.
  const blocks = [...text.matchAll(/^[ \t]*```json[ \t]*\n([\s\S]*?)\n?[ \t]*```[ \t]*$/gm)];
  const last = blocks.at(-1);
  if (!last || last.index + last[0].length !== text.length) throw new Error("the report doesn't end with a JSON block");
  const read = (json: string): unknown => {
    try {
      return JSON.parse(json);
    } catch {
      return undefined;
    }
  };
  const v = read(last[1]!);
  if (v === undefined) throw new Error("the JSON block doesn't parse");
  if (!isObject(v)) throw new Error('the JSON block is not an object');
  if (v['review'] !== brief.number) throw new Error(`it answers review ${String(v['review'])}, not ${brief.number}`);
  const same = blocks.map((b) => read(b[1]!)).filter((b) => isObject(b) && b['review'] === brief.number);
  if (same.some((b) => !isDeepStrictEqual(b, v))) throw new Error('the report holds more than one answer block for this review');
  const rowsOf = (x: unknown) => (Array.isArray(x) ? x : [x]).filter(isObject);
  const unknown = [
    [rowsOf(v), 'review not_checked findings reason earlier'],
    [rowsOf(v['findings']), 'file line breaks sure blocks'],
    [rowsOf(v['reason']), 'status why'],
    [rowsOf(v['earlier']), 'n status why'],
  ].flatMap(([rows, keys]) => (rows as Record<string, unknown>[]).flatMap((r) => Object.keys(r).filter((k) => !(keys as string).split(' ').includes(k))));
  if (unknown.length) throw new Error(`it has a key we don't know: "${unknown[0]}"`);
  const { not_checked, findings, reason, earlier } = v;
  if (!Array.isArray(not_checked) || !not_checked.every(isText)) throw new Error('"not_checked" must be a list of text');
  const whole = (f: unknown) =>
    isObject(f) && isText(f['file']) && (f['line'] === null || Number.isInteger(f['line'])) &&
    isText(f['breaks']) && isText(f['sure']) && typeof f['blocks'] === 'boolean';
  if (!Array.isArray(findings) || !findings.every(whole)) {
    throw new Error('each finding needs "file", "line", "breaks", "sure", and "blocks"');
  }

  let why: Reason | null = null;
  if (brief.askReason) {
    const r = isObject(reason) ? reason : {};
    const status = r['status'];
    if (status !== 'written' && status !== 'not needed' && status !== 'missing') {
      throw new Error('"reason" must say written, not needed, or missing');
    }
    if (status === 'not needed' && !isText(r['why'])) throw new Error('a reason that is not needed has to say why');
    why = { status, why: isText(r['why']) ? r['why'] : '' };
  }

  const rows: Earlier[] = [];
  if (brief.earlier.length) {
    const given = Array.isArray(earlier) ? earlier.filter(isObject) : [];
    for (let n = 1; n <= brief.earlier.length; n++) {
      const [row, extra] = given.filter((e) => e['n'] === n);
      const status = row?.['status'];
      if (extra || (status !== 'fixed' && status !== 'still open' && status !== 'not real')) {
        throw new Error(`earlier finding ${n} must be answered once: fixed, still open, or not real`);
      }
      if (status === 'not real' && !isText(row!['why'])) throw new Error(`earlier finding ${n}: not real has to say why`);
      rows.push({ n, status, why: isText(row!['why']) ? row!['why'] : '' });
    }
  }
  return { not_checked, findings: findings as Finding[], reason: why, earlier: rows };
}

/**
 * The blocking findings written in answers that were refused, however they were shaped. A finding is any
 * object that says it blocks, or says what breaks and doesn't say it doesn't.
 */
export function refusedIn(repo: string, id: string): Finding[] {
  const dir = recordDir(repo);
  const pattern = new RegExp(`^${reviewOf(id)}-\\d+\\.refused\\.json$`);
  const found = readdirSync(dir).filter((f) => pattern.test(f)).flatMap((name) => {
    const report = readJson<Saved>(join(dir, name))?.report ?? '';
    // Each innermost {...}, so that one broken part doesn't hide the rest.
    return [...report.matchAll(/\{[^{}"]*(?:"[^"\\]*(?:\\.[^"\\]*)*"[^{}"]*)*\}/g)].flatMap(([text]): Finding[] => {
      let f: Record<string, unknown>;
      try {
        f = JSON.parse(text);
      } catch {
        return [];
      }
      const says = String(f['blocks']);
      if (says !== 'true' && (says === 'false' || !isText(f['breaks']))) return [];
      return [{
        file: isText(f['file']) ? f['file'] : '?',
        line: Number.isInteger(f['line']) ? (f['line'] as number) : null,
        breaks: isText(f['breaks']) ? f['breaks'] : text,
        sure: isText(f['sure']) ? f['sure'] : 'unknown',
        blocks: true,
      }];
    });
  });
  return [...new Map(found.map((f) => [JSON.stringify(f), f])).values()];
}

export interface Reviewer extends Saved {
  result: Result;
}
export interface Review {
  review: string;
  commit: string;
  start: string;
  files: string[];
  after: string | null;
  reviewers: Reviewer[];
  result: Result;
  /** What is still open: earlier findings not closed, then the new ones. */
  findings: Finding[];
  reason: Reason | null;
}

/** Every review this repository holds. */
export function listReviews(repo: string): Review[] {
  const dir = recordDir(repo);
  if (!existsSync(dir)) return [];
  const ids = readdirSync(dir).flatMap((f) => /^(cb-[0-9a-f]{6})-1\.brief\.json$/.exec(f)?.[1] ?? []);
  return ids.map((id) => readReview(repo, id)!);
}

/** A review with its answers and its result, worked out here and never taken from an agent. */
export function readReview(repo: string, id: string): Review | null {
  const dir = recordDir(repo);
  const review = reviewOf(id);
  if (!/^cb-[0-9a-f]{6}$/.test(review) || !existsSync(dir)) return null;
  const pattern = new RegExp(`^(${review}-\\d+)\\.brief\\.json$`);
  const briefs = readdirSync(dir)
    .flatMap((f) => pattern.exec(f)?.[1] ?? [])
    .sort()
    .map((n) => readBrief(repo, n)!);
  const first = briefs[0];
  if (!first) return null;

  const reviewers = briefs.map((b): Reviewer => {
    const saved = readJson<Saved>(join(dir, `${b.number}.answer.json`)) ??
      readJson<Saved>(join(dir, `${b.number}.refused.json`)) ??
      { number: b.number, agent: null, role: null, model: null, asked: b.text, report: null, refused: 'no answer yet' };
    const a = saved.answer;
    const open = a && (a.findings.length > 0 || a.earlier.some((e) => e.status === 'still open'));
    return { ...saved, result: !a || a.not_checked.length ? 'not reviewed' : open ? 'findings' : 'clean' };
  });

  // The first reviewer is the one asked about the earlier findings.
  const closing = reviewers[0]!.answer;
  const stillOpen = first.earlier.filter((_, i) => !closing || closing.earlier[i]?.status === 'still open');
  const own = [...reviewers.flatMap((r) => r.answer?.findings ?? []), ...refusedIn(repo, review)];
  return {
    review,
    commit: first.commit,
    start: first.start,
    files: first.files,
    after: first.after,
    reviewers,
    result: reviewers.some((r) => r.result === 'not reviewed')
      ? 'not reviewed'
      : reviewers.some((r) => r.result === 'findings') ? 'findings' : 'clean',
    findings: [...stillOpen, ...new Map(own.map((f) => [JSON.stringify(f), f])).values()],
    reason: reviewers[0]?.answer?.reason ?? null,
  };
}

export interface Open {
  finding: Finding;
  /** The review whose chain has to close it. */
  review: string;
}

/**
 * What the reviews of commits in `base`..`head` still hold open, the reviews nearest `head` first.
 * A later look in the same chain that was itself reviewed takes over what its brief listed, no more.
 */
export function openIn(repo: string, base: string, head: string): { reviews: Review[]; open: Open[] } {
  const commits = gitOut(repo, ['rev-list', '--topo-order', `${base}..${head}`]).split('\n');
  const all = listReviews(repo).filter((r) => commits.includes(r.commit));
  // Looks that changed no file share a commit, so there the one with more looks behind it is the newer.
  const depth = (r: Review): number => {
    const before = all.find((b) => b.review === r.after);
    return before ? 1 + depth(before) : 0;
  };
  const reviews = all.sort((a, b) => commits.indexOf(a.commit) - commits.indexOf(b.commit) || depth(b) - depth(a));
  const open = reviews.flatMap((r) => {
    // Every look after this one in its chain. A look's commit comes after the one it follows, so go oldest first.
    const chain = new Set([r.review]);
    for (const next of [...reviews].reverse()) if (next.after && chain.has(next.after)) chain.add(next.review);
    const later = reviews.filter((next) => next !== r && chain.has(next.review) && next.result !== 'not reviewed');
    const shown = new Set(later.flatMap((next) => readBrief(repo, `${next.review}-1`)!.earlier.map((f) => JSON.stringify(f))));
    // One with a gap adds only its own findings: the earlier ones stay with the review it followed.
    const held = r.result === 'not reviewed' ? [...r.reviewers.flatMap((w) => w.answer?.findings ?? []), ...refusedIn(repo, r.review)] : r.findings;
    // Only the newest look takes --after, so it is the one to name.
    return held.filter((f) => !shown.has(JSON.stringify(f))).map((finding) => ({ finding, review: later[0]?.review ?? r.review }));
  });
  return { reviews, open };
}
