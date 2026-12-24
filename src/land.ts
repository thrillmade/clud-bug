// `clud-bug land`: work the review out again from the brief files and the change, then merge.

import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { type Finding, listReviews, problems, type Review, readBrief, readReview } from './record.js';
import { filesIn, git, gitOut, isAncestor, namedRisks, needsReason, readSettings, type Settings, settingsOf, topLevel } from './repo.js';

interface Check {
  name?: string;
  context?: string;
  workflowName?: string;
  status?: string;
  conclusion?: string;
  state?: string;
  startedAt?: string;
}
interface PullRequest {
  number: number;
  state: string;
  baseRefName: string;
  headRefOid: string;
  mergeCommit: { oid: string } | null;
  statusCheckRollup: Check[] | null;
}
interface Refusal {
  what: string;
  next: string;
}

const gh = (args: string[]) => spawnSync('gh', args, { encoding: 'utf8', timeout: 120_000 });
function view(name: string): PullRequest {
  const r = gh(['pr', 'view', name, '--json', 'number,state,baseRefName,headRefOid,mergeCommit,statusCheckRollup']);
  if (r.status !== 0) throw new Error(`gh pr view ${name}: ${r.stderr?.trim() || r.error?.message}`);
  return JSON.parse(r.stdout) as PullRequest;
}
const short = (sha: string) => sha.slice(0, 10);
const at = (f: Finding) => `${f.file}${f.line === null ? '' : `:${f.line}`} ${f.breaks.replace(/\s+/g, ' ')}`;

/** The commit a clean merge of the landing branch was made on top of, else null. */
function beforeCleanMerge(repo: string, commit: string, base: string): string | null {
  const [, a, b, more] = gitOut(repo, ['rev-list', '--parents', '-n1', commit]).split(' ');
  if (!a || !b || more) return null;
  const other = isAncestor(repo, b, base) ? a : isAncestor(repo, a, base) ? b : null;
  const made = git(repo, ['merge-tree', '--write-tree', a, b]);
  return made.ok && made.out.split('\n')[0] === gitOut(repo, ['rev-parse', `${commit}^{tree}`]) ? other : null;
}

/** What is wrong with a review and the looks before it. `chain` comes back newest first. */
function judge(repo: string, review: Review, base: string, settings: Settings): { chain: Review[]; refusals: Refusal[] } {
  const chain = [review];
  const refusals: Refusal[] = [];
  for (let r = review; r.after; ) {
    const before = readReview(repo, r.after);
    if (!before) {
      refusals.push({ what: `review ${r.review} follows ${r.after}, which isn't here`, next: `clud-bug review ${review.commit}` });
      break;
    }
    chain.push((r = before));
  }
  for (const [i, r] of chain.entries()) {
    const before = chain[i + 1];
    const again = `clud-bug review ${r.commit}${r.after ? ` --after ${r.after}` : ''}`;
    for (const who of r.reviewers.filter((w) => w.result === 'not reviewed')) {
      const why = who.refused ?? `not checked: ${who.answer?.not_checked.join(', ')}`;
      refusals.push({ what: `reviewer ${who.number} has no answer that counts (${why})`, next: `${again}, and send each brief to a new agent` });
    }
    const agents = r.reviewers.flatMap((w) => (w.answer && w.agent ? [w.agent] : []));
    if (new Set(agents).size < agents.length) {
      refusals.push({ what: `the same agent answered twice for review ${r.review}`, next: `${again}, and give each brief its own agent` });
    }
    const start = before ? before.commit : gitOut(repo, ['merge-base', base, r.commit]);
    const files = filesIn(repo, start, r.commit);
    if (r.start !== start || JSON.stringify(r.files) !== JSON.stringify(files)) {
      refusals.push({ what: `the files review ${r.review} covered don't match the change now`, next: again });
    }
    const covered = before ? (readBrief(repo, `${before.review}-1`)?.risks ?? []) : [];
    const risks = namedRisks(files, settings).filter((risk) => !covered.includes(risk));
    const two = before ? risks.length > 0 : risks.length > 0 || !settings.since;
    if (two && r.reviewers.length < 2) {
      refusals.push({
        what: `review ${r.review} had 1 reviewer and this needs 2 (${risks.join('; ') || "the repository isn't switched on"})`,
        next: r.after ? again : `${again} --second "${risks.join('; ') || '<the risk>'}"`,
      });
    }
  }
  return { chain, refusals };
}

interface Verdict {
  refusals: Refusal[];
  /** Null when the change has no files, or no review. */
  chain: Review[] | null;
  open: Finding[];
  letThrough: boolean;
}

/** Everything about the change and its review, against `base`: the landing branch as it was before this work. */
function verdict(repo: string, base: string, head: string, settings: Settings, owner: string | undefined): Verdict {
  const none: Verdict = { refusals: [], chain: null, open: [], letThrough: false };
  if (!filesIn(repo, gitOut(repo, ['merge-base', base, head]), head).length) return none;

  const all = listReviews(repo);
  let commit: string | null = head;
  while (commit && !all.some((r) => r.commit === commit)) commit = beforeCleanMerge(repo, commit, base);
  const found = all.filter((r) => r.commit === commit);
  if (!found.length) {
    const earlier = all.find((r) => r.result !== 'not reviewed' && isAncestor(repo, r.commit, head) && !isAncestor(repo, r.commit, base));
    const next = `clud-bug review ${head}${earlier ? ` --after ${earlier.review}` : ''}`;
    return { ...none, refusals: [{ what: `commit ${short(head)} has no review`, next }] };
  }

  const judged = found.map((r) => judge(repo, r, base, settings));
  const { chain, refusals } = judged.sort((a, b) => a.refusals.length - b.refusals.length)[0]!;
  const latest = chain[0]!;

  if (needsReason(repo, gitOut(repo, ['merge-base', base, latest.commit]), latest.commit, settings)) {
    const said = chain.find((r) => r.reason)?.reason;
    if (!said) {
      refusals.push({ what: 'the change needs a reason and no reviewer was asked for one', next: `clud-bug review ${latest.commit}` });
    } else if (said.status === 'missing') {
      refusals.push({
        what: "the change doesn't say why it was made",
        next: `add a file in docs/decisions-branches/, commit, then clud-bug review <new commit> --after ${latest.review}`,
      });
    }
  }

  // A second review of the same commit doesn't close what an earlier one found.
  const others = found.filter((r) => r.review !== latest.review).flatMap((r) => r.findings.filter((f) => f.blocks));
  const open = [...new Map([...latest.findings, ...others].map((f) => [JSON.stringify(f), f])).values()];
  const blocking = open.filter((f) => f.blocks);
  if (!owner) {
    const next = `fix it, commit, then clud-bug review <new commit> --after ${latest.review} (or, if the owner says so, --owner "<their words>")`;
    refusals.push(...blocking.map((f) => ({ what: `blocking finding still open: ${at(f)}`, next })));
  }
  return { refusals, chain, open, letThrough: !!owner && blocking.length > 0 };
}

/** The latest run of each of GitHub's checks has to have finished without failing. */
function checkRefusals(rollup: Check[], number: number): Refusal[] {
  const latest = new Map<string, Check>();
  for (const c of [...rollup].sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''))) {
    latest.set(c.context ?? `${c.workflowName} / ${c.name}`, c);
  }
  return [...latest].flatMap(([name, c]) => {
    const unfinished = c.context ? c.state === 'PENDING' || c.state === 'EXPECTED' : c.status !== 'COMPLETED';
    const passed = c.context ? c.state === 'SUCCESS' : ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c.conclusion ?? '');
    if (unfinished) return [{ what: `GitHub check "${name}" hasn't finished`, next: `gh pr checks ${number} --watch, then clud-bug land ${number}` }];
    return passed ? [] : [{ what: `GitHub check "${name}" failed`, next: `gh pr checks ${number}` }];
  });
}

/** The record as a note on the landed commit and the reviewed one. A note already there stays. */
function writeNotes(repo: string, chain: Review[], merged: string, owner: string | null): void {
  const [latest, ...before] = chain;
  const record = JSON.stringify({ ...latest, owner, before }, null, 2);
  for (const commit of [merged, latest!.commit]) {
    if (git(repo, ['notes', '--ref=clud-bug', 'show', commit]).ok) continue;
    const r = git(repo, ['notes', '--ref=clud-bug', 'add', '-F', '-', commit], record);
    if (!r.ok) throw new Error(r.err);
  }
}

function fetch(repo: string, ...what: string[]): void {
  const r = git(repo, ['fetch', '--quiet', ...what]);
  if (!r.ok) throw new Error(`git fetch: ${r.err}`);
}

/** What the hook couldn't save about these reviews, such as a later, different answer. */
function showProblems(repo: string, chain: Review[]): void {
  for (const line of problems(repo).filter((l) => chain.some((r) => l.includes(r.review)))) console.error(`clud-bug: ${line}`);
}

function refuse(number: number, refusals: Refusal[]): never {
  const list = refusals.map((r) => `- ${r.what}.\n  Next: ${r.next}`).join('\n');
  throw new Error(`not landing pull request ${number}:\n${list}`);
}

export function land(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { merge: { type: 'boolean' }, owner: { type: 'string' }, subject: { type: 'string' }, 'body-file': { type: 'string' } },
  });
  const [name, extra] = positionals;
  if (!name || extra) throw new Error('usage: clud-bug land <pull request number or branch>');
  const owner = values.owner?.trim() || undefined;

  const repo = topLevel();
  fetch(repo, '--prune', 'origin');
  const pr = view(name);
  const { number, headRefOid: head, baseRefName: branch } = pr;
  if (!git(repo, ['cat-file', '-e', `${head}^{commit}`]).ok) fetch(repo, 'origin', `refs/pull/${number}/head`);

  const rerun = `clud-bug land ${number}${owner ? ` --owner '${owner.replace(/'/g, `'\\''`)}'` : ''}`;
  const note = (chain: Review[], merged: string, letThrough: boolean) => {
    try {
      writeNotes(repo, chain, merged, letThrough ? owner! : null);
    } catch (e) {
      throw new Error(`pull request ${number} merged as ${merged}, but its note could not be written (${(e as Error).message}). Run: ${rerun}`);
    }
  };

  if (pr.state === 'MERGED') {
    const merged = pr.mergeCommit!.oid;
    const v = verdict(repo, `${merged}^1`, head, settingsOf(repo, branch), owner);
    if (v.refusals.length) refuse(number, v.refusals);
    if (v.chain) note(v.chain, merged, v.letThrough);
    console.log(`Pull request ${number} had already merged as ${merged}. ${v.chain ? 'Its note is written.' : 'It changes no files, so it needs no note.'}`);
    return;
  }
  if (pr.state !== 'OPEN') refuse(number, [{ what: `it is ${pr.state.toLowerCase()}`, next: `gh pr reopen ${number}` }]);

  const refusals: Refusal[] = [];
  let v: Verdict | null = null;
  try {
    const settings = settingsOf(repo, branch);
    v = verdict(repo, gitOut(repo, ['rev-parse', settings.ref]), head, settings, owner);
    refusals.push(...v.refusals);
  } catch (e) {
    let lands = '<the landing branch>';
    try {
      lands = readSettings(repo, head).lands;
    } catch {
      // The settings can't say which branch it should be.
    }
    refusals.push({
      what: `it goes into ${branch}, which can't be landed into (${(e as Error).message})`,
      next: `gh pr edit ${number} --base ${lands}`,
    });
  }
  refusals.push(...checkRefusals(pr.statusCheckRollup ?? [], number));
  if (v?.chain) showProblems(repo, v.chain);
  if (refusals.length || !v) refuse(number, refusals);
  if (!pr.statusCheckRollup?.length) console.log('GitHub ran no checks on this commit.');

  const merge = gh([
    'pr', 'merge', String(number), values.merge ? '--merge' : '--squash', '--match-head-commit', head,
    ...(values.subject === undefined ? [] : ['--subject', values.subject]),
    ...(values['body-file'] === undefined ? [] : ['--body-file', values['body-file']]),
  ]);
  // GitHub's answer counts, not gh's exit status: it can fail after the merge went through.
  let after: PullRequest;
  try {
    after = view(String(number));
  } catch (e) {
    throw new Error(`can't tell whether pull request ${number} merged (${(e as Error).message}). Run: ${rerun}`);
  }
  if (after.state !== 'MERGED' || !after.mergeCommit) {
    throw new Error(`GitHub did not merge pull request ${number}: ${merge.stderr?.trim() || 'it is still open'}. Run: gh pr view ${number}`);
  }
  const merged = after.mergeCommit.oid;
  console.log(`Merged pull request ${number} into ${branch} as ${merged}.`);
  if (v.chain) {
    // The landed commit is GitHub's; bring it here before noting it. A failure shows up in the note.
    git(repo, ['fetch', '--quiet', 'origin']);
    note(v.chain, merged, v.letThrough);
  } else console.log('It changes no files, so it needed no review.');
  const rest = v.open.filter((f) => !f.blocks);
  if (rest.length) console.log(`File these:\n${rest.map((f) => `- ${at(f)}`).join('\n')}`);
}
