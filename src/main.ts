#!/usr/bin/env node
// clud-bug: check that work was reviewed before it lands. See docs/review-record.md.

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { check, init } from './admin.js';
import { beforeCommand } from './guard.js';
import { agentFinished } from './hook.js';
import { land } from './land.js';
import { lock } from './lock.js';
import { type Brief, type Finding, listReviews, marker, nameOf, openIn, problems, type Reason, readBrief, readReview, recordDir, reviewOf, write } from './record.js';
import { coverage, covers, diffArgs, fetch, REPAIRS, git, gitOut, isAncestor, namedRisks, needsReason, readSettings, topLevel } from './repo.js';

const USAGE = `clud-bug checks that work was reviewed by another agent before it lands.

usage:
  clud-bug review <commit> [--second "<the risk>"] [--after <review number>]
      Print the brief for each reviewer.
  clud-bug land <pull request number or branch> [--merge] [--owner "<their words>"] [--subject "<text>"] [--body-file <file>]
      Check the record, then merge.
  clud-bug check
      List the commits that landed with no record.
  clud-bug init [--lands <branch>]
      Write the settings file.
  clud-bug lock
      Set up the 2 hooks in Claude Code's managed settings. Asks for sudo.`;
const UPGRADING = 'https://github.com/thrillmade/clud-bug/blob/main/CHANGELOG.md#upgrading-from-an-older-version';
// Commands and flags of the versions before 2.0, so that each gets an answer and not a parse error.
const GONE = new Set(['add', 'audit', 'build-bundle', 'config', 'configure-github', 'edit-workflow', 'eval', 'list', 'post-check-run', 'post-inline-threads', 'refresh', 'remove', 'render', 'resolve-threads', 'review-done', 'review-prompt', 'select-review-event', 'update', 'update-skill-usage', 'usage', '--spec-version']);
const GONE_FLAGS = new Map([
  ['review', ['--pr', '--repo', '--range', '--trigger', '--json', '--dry-run', '--local-only', '--preset', '--diff-size', '--pending', '--quiet', '-q']],
  ['init', ['--accept-all', '-y', '--offline', '--no-set-protection', '--with-skdd', '--with-local-review', '--with-hooks', '--no-hooks', '--with-design', '--branch', '--preset', '--strict', '--no-strict', '--commit', '--hook-trigger', '--quiet', '-q']],
]);
const FIRST = 'anything that could break, whether the docs still match the code, and whether names, numbers, and claims in changed text are true.';
const USUAL = ['money', 'sign-in', 'permissions', 'saved data', 'client files', 'a release', 'private material made public', 'a change to the checks'];

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

function format(b: Omit<Brief, 'text'>): string {
  const example = [
    `  "review": "${b.number}"`,
    '  "not_checked": ["<a part of the change you could not read or check>"]',
    '  "findings": [{"file": "<path>", "line": <number or null>, "breaks": "<what breaks>", "sure": "<how sure>", "blocks": <true or false>}]',
    ...(b.askReason ? ['  "reason": {"status": "<written, not needed, or missing>", "why": "<needed for not needed>"}'] : []),
    ...(b.earlier.length ? ['  "earlier": [{"n": 1, "status": "<fixed, still open, or not real>", "why": "<needed for not real>"}]'] : []),
  ];
  return `End your report with 1 JSON block in this format, with nothing after it. An empty list means none. "not_checked" is for parts of the change you could not read or check, not tests to run elsewhere (say that in "sure").\n\`\`\`json\n{\n${example.join(',\n')}\n}\n\`\`\``;
}

function briefText(b: Omit<Brief, 'text'>, repo: string, startIs: string, lookFor: string, lands: string, bases: string[]): string {
  const list = (files: string[]) => files.map((f) => `- ${/[\x00-\x1f]/.test(f) ? JSON.stringify(f) : f}`);
  return [
    marker(b.number, repo),
    '',
    `Commit: ${b.commit}`,
    `Start: ${b.start} (${startIs})`,
    `Diff: git -C ${quote(repo)} ${diffArgs(b.start, b.commit).join(' ')}`,
    'Files:',
    ...list(b.files),
    ...(b.landed.length
      ? ['', `These files also changed on ${lands} in the meantime, and here they still differ from ${lands}. Check that what landed there isn't undone:`, ...list(b.landed),
          ...bases.map((base) => `Diff against ${lands}: git -C ${quote(repo)} --literal-pathspecs ${diffArgs(base, b.commit, '--', ...b.landed.map(quote)).join(' ')}`)]
      : []),
    '',
    `Look for: ${lookFor}`,
    ...(b.askReason ? ['', 'Also answer: does the change say why it was made?'] : []),
    ...(b.earlier.length
      ? ['', 'Earlier findings. Answer each one:', ...b.earlier.map((f: Finding, i) =>
          `${i + 1}. ${oneLine(f.file)}${f.line === null ? '' : `:${f.line}`} ${oneLine(f.breaks)} (${oneLine(f.sure)}; ${f.blocks ? 'blocks' : 'does not block'})`)]
      : []),
    '',
    format(b),
  ].join('\n')
    // Half an emoji can't be printed: it would reach the reviewer changed, and the brief wouldn't be whole.
    .replace(/\p{Cs}/gu, (half) => `\\u${half.charCodeAt(0).toString(16)}`);
}

function review(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { after: { type: 'string' }, second: { type: 'string' } },
  });
  const [name, extra] = positionals;
  if (!name || extra) throw new Error(USAGE);

  const repo = topLevel();
  const commit = gitOut(repo, ['rev-parse', '--verify', '--end-of-options', `${name}^{commit}`]);
  // `land` judges by what origin has now, so a brief made from an older copy of it wouldn't count.
  if (git(repo, ['remote', 'get-url', 'origin']).ok) {
    try {
      fetch(repo);
    } catch (e) {
      console.error(`clud-bug: can't fetch, so this goes by the copy of origin here (${(e as Error).message})`);
    }
  }
  const settings = readSettings(repo, commit);
  if (settings.repairs) console.error(`clud-bug: ${REPAIRS(settings.lands)}`);

  const after = values.after === undefined ? null : reviewOf(values.after);
  let startIs: string;
  let earlier: Finding[] = [];
  let covered: string[] = [];
  // The newest answer about the reason in the looks before this one.
  let said: Reason | null = null;
  if (after) {
    if (values.second !== undefined) throw new Error('a second look takes no --second');
    const before = readReview(repo, after);
    if (!before) throw new Error(`there is no review ${after} here`);
    // One that wasn't reviewed, looked at another line of commits, or no longer covers what it has to, doesn't stand in the way.
    const next = listReviews(repo).find((r) => r.after === after && r.result !== 'not reviewed' && isAncestor(repo, r.commit, commit) && covers(r, coverage(repo, settings.ref, before.commit, r.commit)))?.review;
    if (next) throw new Error(`${after} already has a second look, ${next}. Take the next one after that: --after ${next}`);
    // One with a gap and a blocking finding can still be followed, or nothing could close the finding.
    if (before.result === 'not reviewed' && !before.findings.some((f) => f.blocks)) {
      const why = before.reviewers.flatMap((r) =>
        r.result === 'not reviewed' ? [`${nameOf(r.number)}, reviewer ${r.number}: ${r.refused ?? `not checked: ${r.answer?.not_checked.join(', ')}`}`] : []);
      throw new Error(`${after} is not reviewed, so there is nothing to take a second look after (${why.join('; ')})`);
    }
    if (!git(repo, ['merge-base', '--is-ancestor', before.commit, commit]).ok) {
      throw new Error(`${commit} doesn't build on ${before.commit}, the commit ${after} reviewed; ask for a new review`);
    }
    startIs = `the commit reviewed as ${after}`;
    // Its own findings, then everything else still open in the change.
    const all = [...before.findings, ...openIn(repo, settings.ref, commit).open.map((o) => o.finding)];
    earlier = [...new Map(all.map((f) => [JSON.stringify(f), f])).values()];
    let look = before;
    for (said = look.reason; look.after; said ??= look.reason) look = readReview(repo, look.after)!;
    covered = readBrief(repo, `${after}-1`)!.risks;
  } else {
    startIs = `merge base with ${settings.ref.replace(/^refs\/(heads|remotes)\//, '')}`;
  }

  const { start, files, landed, bases } = coverage(repo, settings.ref, after && readReview(repo, after)!.commit, commit);
  // A look needs no changed file when it has earlier findings, since the fix may be in the commit already
  // reviewed, or when the commit is a new one.
  if (!files.length && !landed.length && !(after && (earlier.length || commit !== start))) throw new Error(`nothing to review between ${start} and ${commit}`);

  const named = namedRisks([...files, ...landed], settings);
  if (values.second !== undefined) {
    if (!oneLine(values.second)) throw new Error('--second needs the risk in words');
    named.push(oneLine(values.second));
  }
  // A second look gets a second reviewer only for a risk nobody has been told to look at.
  const fresh = named.filter((r) => !covered.includes(r));
  const two = after ? fresh.length > 0 : named.length > 0 || !settings.since;
  const asked = !two ? [] : fresh.length ? fresh : USUAL;
  const risk = fresh.join('; ') || `${USUAL.slice(0, -1).join(', ')}, and ${USUAL.at(-1)}`;
  const risks = [...new Set([...covered, ...asked])];

  const id = `cb-${randomBytes(3).toString('hex')}`;
  const briefs = (two ? [1, 2] : [1]).map((n): Brief => {
    const b = {
      number: `${id}-${n}`,
      commit,
      start,
      files,
      landed,
      after,
      askReason: n === 1 && (!said || said.status === 'missing') && needsReason(repo, bases, commit, settings),
      risks,
      earlier: n === 1 ? earlier : [],
    };
    const lookFor =
      n === 2 ? `${after ? 'at the fix only, and ' : ''}only this risk: ${risk}.`
      : after && !files.length && !landed.length ? (earlier.length ? 'Nothing changed since the last look. Check each earlier finding against the commit.' : 'No file changed since the last look. Check the commit itself, such as its message.')
      : after ? `at the fix only${landed.length ? ', and at what changed on the landing branch' : ''}: ${FIRST}${covered.length ? ` Also this risk: ${covered.join('; ')}.` : ''}`
      : FIRST;
    return { ...b, text: briefText(b, repo, startIs, lookFor, settings.lands, bases) };
  });

  // Only the last day's: each line starts with its time.
  const recent = problems(repo).filter((l) => Date.now() - Date.parse(l.split(' ')[0]!) < 86_400_000);
  for (const line of recent.slice(-10)) console.error(`clud-bug: ${line}`);
  const dir = recordDir(repo);
  for (const b of briefs) {
    if (!write(dir, `${b.number}.brief.json`, b)) throw new Error(`review number ${b.number} is taken; run it again`);
  }
  console.log(briefs.map((b, i) => `===== brief ${i + 1} of ${briefs.length}, for ${nameOf(b.number)}: send it whole to its own \`reviewer\` agent =====\n${b.text}`).join('\n\n'));
}

async function main([command, ...rest]: string[]): Promise<void> {
  // This hook answers for itself: it refuses when it can't tell.
  if (command === 'hook' && rest[0] === 'before-command') {
    process.exitCode = await beforeCommand();
    return;
  }
  if (command === 'hook') {
    // Whatever happens, a hook exits 0 and prints nothing.
    try {
      let input = '';
      for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk;
      if (rest[0] === 'agent-finished') agentFinished(input);
    } catch {
      return;
    }
    return;
  }
  const gone = command !== undefined && (GONE.has(command) ? command
    : rest.map((a) => a.split('=')[0]!).find((a) => GONE_FLAGS.get(command)?.includes(a)));
  if (gone) throw new Error(`"${gone === command ? command : `${command} ${gone}`}" is gone as of 2.0. See ${UPGRADING}`);
  if (command === undefined || command === 'help' || [command, ...rest].some((a) => a === '--help' || a === '-h')) {
    console.log(USAGE);
    return;
  }
  if (command === '--version' || command === '-v') {
    console.log((JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version);
    return;
  }
  if (command === 'review') return review(rest);
  if (command === 'land') return land(rest);
  if (command === 'check') return check(rest);
  if (command === 'init') return init(rest);
  if (command === 'lock') return lock(rest);
  throw new Error(`there is no command "${command}".\n\n${USAGE}`);
}

main(process.argv.slice(2)).catch((e: Error) => {
  console.error(`clud-bug: ${e.message}`);
  process.exitCode = 1;
});
