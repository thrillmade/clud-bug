#!/usr/bin/env node
// clud-bug: print the briefs for a review, and save what the reviewers answer. See docs/review-record.md.

import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { agentFinished } from './hook.js';
import { type Brief, type Finding, marker, problems, readBrief, readReview, recordDir, reviewOf, write } from './record.js';
import { filesIn, git, gitOut, namedRisks, needsReason, readSettings } from './repo.js';

const USAGE = 'usage: clud-bug review <commit> [--second "<the risk>"] [--after <review number>]';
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

function briefText(b: Omit<Brief, 'text'>, repo: string, startIs: string, lookFor: string): string {
  return [
    marker(b.number, repo),
    '',
    `Commit: ${b.commit}`,
    `Start: ${b.start} (${startIs})`,
    `Diff: git -C ${quote(repo)} diff --no-renames ${b.start} ${b.commit}`,
    'Files:',
    ...b.files.map((f) => `- ${/[\x00-\x1f]/.test(f) ? JSON.stringify(f) : f}`),
    '',
    `Look for: ${lookFor}`,
    ...(b.askReason ? ['', 'Also answer: does the change say why it was made?'] : []),
    ...(b.earlier.length
      ? ['', 'Earlier findings. Answer each one:', ...b.earlier.map((f: Finding, i) =>
          `${i + 1}. ${oneLine(f.file)}${f.line === null ? '' : `:${f.line}`} ${oneLine(f.breaks)} (${oneLine(f.sure)}; ${f.blocks ? 'blocks' : 'does not block'})`)]
      : []),
    '',
    format(b),
  ].join('\n');
}

function review(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { after: { type: 'string' }, second: { type: 'string' } },
  });
  const [name, extra] = positionals;
  if (!name || extra) throw new Error(USAGE);

  const top = git(process.cwd(), ['rev-parse', '--show-toplevel']);
  if (!top.ok) throw new Error('not in a git repository');
  const repo = top.out.replace(/\n$/, '');
  const commit = gitOut(repo, ['rev-parse', '--verify', '--end-of-options', `${name}^{commit}`]);
  const settings = readSettings(repo, commit);

  const after = values.after === undefined ? null : reviewOf(values.after);
  let start: string;
  let startIs: string;
  let earlier: Finding[] = [];
  let covered: string[] = [];
  if (after) {
    if (values.second !== undefined) throw new Error('a second look takes no --second');
    const before = readReview(repo, after);
    if (!before) throw new Error(`there is no review ${after} here`);
    if (before.result === 'not reviewed') {
      const why = before.reviewers.flatMap((r) =>
        r.result === 'not reviewed' ? [`${r.number}: ${r.refused ?? `not checked: ${r.answer?.not_checked.join(', ')}`}`] : []);
      throw new Error(`${after} is not reviewed, so there is nothing to take a second look after (${why.join('; ')})`);
    }
    if (!git(repo, ['merge-base', '--is-ancestor', before.commit, commit]).ok) {
      throw new Error(`${commit} doesn't build on ${before.commit}, the commit ${after} reviewed; ask for a new review`);
    }
    start = before.commit;
    startIs = `the commit reviewed as ${after}`;
    earlier = before.findings;
    covered = readBrief(repo, `${after}-1`)!.risks;
  } else {
    start = gitOut(repo, ['merge-base', settings.ref, commit]);
    startIs = `merge base with ${settings.ref.replace(/^refs\/(heads|remotes)\//, '')}`;
  }

  const files = filesIn(repo, start, commit);
  if (!files.length) throw new Error(`nothing to review between ${start} and ${commit}`);

  const named = namedRisks(files, settings);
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
      after,
      askReason: !after && n === 1 && needsReason(repo, start, commit, settings),
      risks,
      earlier: n === 1 ? earlier : [],
    };
    const lookFor =
      n === 2 ? `${after ? 'at the fix only, and ' : ''}only this risk: ${risk}.`
      : after ? `at the fix only: ${FIRST}${covered.length ? ` Also this risk: ${covered.join('; ')}.` : ''}`
      : FIRST;
    return { ...b, text: briefText(b, repo, startIs, lookFor) };
  });

  for (const line of problems(repo).slice(-10)) console.error(`clud-bug: ${line}`);
  const dir = recordDir(repo);
  for (const b of briefs) {
    if (!write(dir, `${b.number}.brief.json`, b, true)) throw new Error(`review number ${b.number} is taken; run it again`);
  }
  console.log(briefs.map((b, i) => `===== brief ${i + 1} of ${briefs.length}: send it whole to its own \`reviewer\` agent =====\n${b.text}`).join('\n\n'));
}

async function main([command, ...rest]: string[]): Promise<void> {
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
  if (command !== 'review') throw new Error(USAGE);
  review(rest);
}

main(process.argv.slice(2)).catch((e: Error) => {
  console.error(`clud-bug: ${e.message}`);
  process.exitCode = 1;
});
