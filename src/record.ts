// The files under <git common dir>/clud-bug/: each brief, each answer, and why an answer didn't count.

import { appendFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commonDir } from './repo.js';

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
export function isWhole(message: string, brief: string): boolean {
  const text = message.replace(/\r\n/g, '\n');
  const first = markers(text)[0];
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

export function note(dir: string, line: string): void {
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'problems.log'), `${new Date().toISOString()} ${line.replace(/\s+/g, ' ')}\n`);
}

export function problems(repo: string): string[] {
  const path = join(recordDir(repo), 'problems.log');
  return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : [];
}

export const readBrief = (repo: string, number: string) => readJson<Brief>(join(recordDir(repo), `${number}.brief.json`));

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The JSON block the report ends with, checked against what this brief asked. Throws the reason. */
export function parseAnswer(report: string, brief: Brief): Answer {
  const text = report.trim();
  const open = [...text.matchAll(/^[ \t]*```json[ \t]*$/gm)].pop();
  if (!open || !text.endsWith('```')) throw new Error("the report doesn't end with a JSON block");
  let v: unknown;
  try {
    v = JSON.parse(text.slice(open.index + open[0].length, -3));
  } catch {
    throw new Error("the JSON block doesn't parse");
  }
  if (!isObject(v)) throw new Error('the JSON block is not an object');
  if (v['review'] !== brief.number) throw new Error(`it answers review ${String(v['review'])}, not ${brief.number}`);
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
    findings: [...stillOpen, ...reviewers.flatMap((r) => r.answer?.findings ?? [])],
    reason: reviewers[0]?.answer?.reason ?? null,
  };
}
