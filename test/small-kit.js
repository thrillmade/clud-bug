// Throwaway repositories with a bare `origin`, a stand-in `gh`, and reviewers that answer through the hook.

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';

export const MAIN = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const GH = fileURLToPath(new URL('./small-gh.mjs', import.meta.url));
export const SETTINGS = '.claude/skills/.clud-bug.json';

const made = [];
export const cleanUp = () => made.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
export const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'small-')));
  made.push(d);
  return d;
};

const identity = { GIT_AUTHOR_NAME: 'Tess', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Tess', GIT_COMMITTER_EMAIL: 't@example.com' };

export function git(repo, ...args) {
  const r = spawnSync('git', ['-C', repo, '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env: { ...process.env, ...identity } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

export function write(repo, files) {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), body);
  }
}
export function commit(repo, files, message = 'change') {
  write(repo, files);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', message, '--allow-empty');
  return git(repo, 'rev-parse', 'HEAD');
}

/**
 * `acme/widget`: main and dev on a bare origin, a clone on `feat`, and pull request 1 from feat into dev.
 * `settings` of null leaves dev without a settings file.
 */
export function world({ settings = {}, base = {} } = {}) {
  const root = temp();
  const origin = join(root, 'acme', 'widget.git');
  const repo = join(root, 'clone');
  mkdirSync(origin, { recursive: true });
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  spawnSync('git', ['clone', '-q', origin, repo]);
  git(repo, 'checkout', '-qb', 'dev');
  const since = commit(repo, { 'a.txt': 'one\n', ...base }, 'base');
  git(repo, 'push', '-q', 'origin', 'dev:main');
  if (settings) commit(repo, { [SETTINGS]: JSON.stringify({ lands: 'dev', since, ...settings }) }, 'switch on');
  git(repo, 'push', '-qu', 'origin', 'dev');
  git(repo, 'checkout', '-qb', 'feat');

  const state = join(root, 'gh.json');
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\nexec node '${GH}' "$@"\n`);
  chmodSync(join(bin, 'gh'), 0o755);
  const env = { ...process.env, ...identity, HOME: root, PATH: `${bin}:${process.env.PATH}`, GH_STATE: state, CLUD_BUG_CHECKS_WAIT_MS: '0' };
  delete env.GH_REPO;
  writeFileSync(state, JSON.stringify({ origin, repos: { 'acme/widget': origin }, prs: { 1: { base: 'dev', head: 'feat' } }, calls: [] }));
  return { root, origin, repo, since, state, env };
}

export const gh = (w) => JSON.parse(readFileSync(w.state, 'utf8'));
export function setGh(w, change) {
  const s = gh(w);
  change(s);
  writeFileSync(w.state, JSON.stringify(s));
}
export const pr = (w, more) => setGh(w, (s) => Object.assign(s.prs[1], more));

export const run = (w, ...args) => spawnSync('node', [MAIN, ...args], { cwd: w.repo, encoding: 'utf8', env: w.env });

/** Commit on feat, and push it. */
export function change(w, files = { 'b.txt': 'two\n' }) {
  const head = commit(w.repo, files);
  git(w.repo, 'push', '-q', 'origin', 'HEAD:feat');
  return head;
}

/** Push to dev from a second clone, so this one is stale. */
export function moveDev(w, files) {
  const other = join(temp(), 'other');
  spawnSync('git', ['clone', '-q', '-b', 'dev', w.origin, other]);
  const tip = commit(other, files, 'moved');
  git(other, 'push', '-q', 'origin', 'dev');
  return tip;
}

export function review(w, ...args) {
  const r = run(w, 'review', ...args);
  expect(r.status, r.stderr).toBe(0);
  const briefs = r.stdout.trim().split(/^===== brief .*$/m).map((s) => s.trim()).filter(Boolean);
  const numbers = briefs.map((b) => /^\[clud-bug review (\S+)\]/.exec(b)[1]);
  return { briefs, numbers, id: numbers[0].slice(0, -2) };
}

/** A new agent is sent `brief` and reports an answer made from `more`, or the text `more` makes of the review number. */
export function answer(w, brief, more = {}, agent) {
  const number = /^\[clud-bug review (\S+)\]/.exec(brief)[1];
  const report = typeof more === 'function' ? more(number) : `\`\`\`json\n${JSON.stringify({ review: number, not_checked: [], findings: [], ...more })}\n\`\`\``;
  const path = join(temp(), 'agent.jsonl');
  writeFileSync(path, JSON.stringify({ type: 'user', message: { role: 'user', content: brief } }) + '\n');
  const event = { hook_event_name: 'SubagentStop', cwd: w.repo, agent_id: agent ?? `agent-${number}`, agent_type: 'reviewer', agent_transcript_path: path, last_assistant_message: report };
  const r = spawnSync('node', [MAIN, 'hook', 'agent-finished'], { input: JSON.stringify(event), encoding: 'utf8', env: w.env });
  expect(r.status).toBe(0);
}

/** Review HEAD (or what `args` says) and answer every brief; `answers[i]` goes to reviewer i + 1. */
export function reviewed(w, args = ['HEAD'], answers = []) {
  const r = review(w, ...args);
  r.briefs.forEach((b, i) => answer(w, b, answers[i]));
  return r;
}
