// `clud-bug land`: work the review out again from the brief files and the change, then merge.

import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { Damaged, type Finding, listReviews, nameOf, openIn, problems, type Review, readBrief, readReview } from './record.js';
import { coverage, covers, fetch, git, gitOut, GitStopped, isAncestor, namedBesideDev, namedRisks, needsReason, readSettings, REPAIRS, SETTINGS_PATH, type Settings, settingsOf, topLevel, wrongSettings } from './repo.js';

interface Check {
  name?: string;
  context?: string;
  workflowName?: string;
  status?: string;
  conclusion?: string;
  state?: string;
}
interface PullRequest {
  number: number;
  state: string;
  baseRefName: string;
  headRefName: string;
  /** The branch is in a fork. */
  isCrossRepository: boolean;
  headRefOid: string;
  mergeCommit: { oid: string } | null;
  statusCheckRollup: Check[] | null;
}
interface Refusal {
  what: string;
  /** What has to be done before `next`, in words. */
  first?: string;
  /** A command that runs as printed. */
  next: string;
  /** What to do after it, in words. */
  then?: string;
}

const gh = (args: string[]) => spawnSync('gh', args, { encoding: 'utf8', timeout: 120_000 });
function view(name: string): PullRequest {
  const r = gh(['pr', 'view', name, '--json', 'number,state,baseRefName,headRefName,isCrossRepository,headRefOid,mergeCommit,statusCheckRollup']);
  if (r.status !== 0) throw new Error(`gh pr view ${name}: ${r.stderr?.trim() || r.error?.message}`);
  return JSON.parse(r.stdout) as PullRequest;
}
const short = (sha: string) => sha.slice(0, 10);
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
// The next step names a commit, not HEAD: the person may be on another branch.
const inPlace = (head: string) => `Name the new commit in place of ${short(head)}:`;
const at = (f: Finding) => `${f.file}${f.line === null ? '' : `:${f.line}`} ${f.breaks.replace(/\s+/g, ' ')}`;

/** The commit a clean merge of the landing branch was made on top of, else null. */
function beforeCleanMerge(repo: string, commit: string, base: string): string | null {
  const [, a, b, more] = gitOut(repo, ['rev-list', '--parents', '-n1', commit]).split(' ');
  if (!a || !b || more) return null;
  const other = isAncestor(repo, b, base) ? a : isAncestor(repo, a, base) ? b : null;
  const made = git(repo, ['merge-tree', '--write-tree', a, b]);
  return made.ok && made.out.split('\n')[0] === gitOut(repo, ['rev-parse', `${commit}^{tree}`]) ? other : null;
}

/** The newest reviewed commit here that builds on `head` and isn't on any of origin's branches. */
function neverPushed(repo: string, head: string): Review | undefined {
  const reviews = listReviews(repo).filter((r) => r.result !== 'not reviewed');
  if (!reviews.length) return undefined;
  const newer = gitOut(repo, ['rev-list', '--topo-order', '--ignore-missing', `--ancestry-path=${head}`, ...reviews.map((r) => r.commit), '--not', head, '--remotes=origin']);
  return newer.split('\n').flatMap((commit) => reviews.find((r) => r.commit === commit) ?? [])[0];
}

/** What is wrong with a review and the looks before it, the reason included. `chain` comes back newest first. */
function judge(repo: string, review: Review, head: string, base: string, settings: Settings): { chain: Review[]; refusals: Refusal[] } {
  const chain = [review];
  const refusals: Refusal[] = [];
  for (let r = review; r.after; ) {
    const before = readReview(repo, r.after);
    if (!before) {
      refusals.push({ what: `review ${r.review} follows ${r.after}, which isn't here`, next: `clud-bug review ${head}` });
      break;
    }
    chain.push((r = before));
  }
  const nows = chain.map((r, i) => coverage(repo, base, chain[i + 1]?.commit ?? null, r.commit));
  for (const [i, r] of chain.entries()) {
    const before = chain[i + 1];
    const { files, landed } = nows[i]!;
    // A second look that wasn't reviewed is asked for again; anything else wrong takes a fresh review.
    const again =
      i > 0 ? `clud-bug review ${head}`
      : `clud-bug review ${r.commit}${r.after && r.result === 'not reviewed' ? ` --after ${r.after}` : ''}`;
    for (const who of r.reviewers.filter((w) => w.result === 'not reviewed')) {
      const why = who.refused ?? `not checked: ${who.answer?.not_checked.join(', ')}`;
      refusals.push({ what: `${nameOf(who.number)}, reviewer ${who.number}, has no answer that counts (${why})`, next: again, then: 'send each brief to a new agent' });
    }
    const agents = r.reviewers.flatMap((w) => (w.answer && w.agent ? [w.agent] : []));
    if (new Set(agents).size < agents.length) {
      refusals.push({ what: `the same agent answered as both Beetle and Wasp for review ${r.review}`, next: again, then: 'give each brief its own agent' });
    }
    if (!covers(r, nows[i]!)) {
      // The look before it still stands, so 1 more after that one is enough.
      const look = before && before.result !== 'not reviewed' ? `clud-bug review ${i > 0 ? head : r.commit} --after ${before.review}` : again;
      refusals.push({ what: `the files review ${r.review} covered don't match the change now`, next: look });
    }
    const covered = before ? (readBrief(repo, `${before.review}-1`)?.risks ?? []) : [];
    const risks = namedRisks([...files, ...landed], settings).filter((risk) => !covered.includes(risk));
    const two = before ? risks.length > 0 : risks.length > 0 || !settings.since;
    if (two && r.reviewers.length < 2) {
      refusals.push({
        what: `review ${r.review} had 1 reviewer, Beetle, and this needs 2, with Wasp (${risks.join('; ') || "the repository isn't switched on"})`,
        // Named risks and a repository not switched on get 2 reviewers by themselves; --second makes sure.
        next: !r.after && risks.length ? `${again} --second ${quote(risks.join('; '))}` : again,
      });
    }
  }
  const latest = chain[0]!;
  if (needsReason(repo, nows[0]!.bases, latest.commit, settings)) {
    const said = chain.find((r) => r.reason)?.reason;
    if (!said) {
      refusals.push({ what: 'the change needs a reason and no reviewer was asked for one', next: `clud-bug review ${head}` });
    } else if (said.status === 'missing') {
      refusals.push({
        what: "the change doesn't say why it was made",
        first: `Add a file in docs/decisions-branches/ and commit. ${inPlace(head)}`,
        next: `clud-bug review ${head} --after ${latest.review}`,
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
  /** The blocking findings the owner's words let through. */
  letThrough: Finding[];
}

/** Everything about the change and its review, against `base`: the landing branch as it was before this work. */
function verdict(repo: string, base: string, head: string, settings: Settings, owner: string | undefined, rerun: string): Verdict {
  const none: Verdict = { refusals: [], chain: null, open: [], letThrough: [] };
  const { files, landed } = coverage(repo, base, null, head);
  if (!files.length && !landed.length) return none;

  const { reviews, open } = openIn(repo, base, head);
  const blocking = open.filter((o) => o.finding.blocks);
  const stillOpen: Refusal[] = owner ? [] : blocking.map((o) => ({
    what: `blocking finding still open: ${at(o.finding)}`,
    first: `Fix it and commit, or if the owner says so, run ${rerun} with --owner "<their words>". ${inPlace(head)}`,
    next: `clud-bug review ${head} --after ${o.review}`,
  }));
  const letThrough = owner ? blocking.map((o) => o.finding) : [];

  let commit: string | null = head;
  while (commit && !reviews.some((r) => r.commit === commit)) commit = beforeCleanMerge(repo, commit, base);
  const found = reviews.filter((r) => r.commit === commit);
  if (!found.length) {
    // The look that holds something open, else the nearest one that was reviewed.
    const earlier = blocking[0]?.review ?? reviews.find((r) => r.result !== 'not reviewed')?.review;
    const next = `clud-bug review ${head}${earlier ? ` --after ${earlier}` : ''}`;
    return { ...none, letThrough, refusals: [{ what: `commit ${short(head)} has no review`, next }, ...stillOpen] };
  }

  const judged = found.map((r) => judge(repo, r, head, base, settings));
  // Between equals, the one with more looks: a look that changed no file shares its commit with the one before.
  const { chain, refusals } = judged.sort((a, b) => a.refusals.length - b.refusals.length || b.chain.length - a.chain.length)[0]!;
  return { refusals: [...refusals, ...stillOpen], chain, open: open.map((o) => o.finding), letThrough };
}

/**
 * Every run GitHub lists has to have finished, and `gh pr checks`, which keeps the latest of each
 * name, workflow, and event, has to show each one passed or skipped.
 */
function checkRefusals(rollup: Check[], number: number, rerun: string): Refusal[] {
  if (!rollup.length) return [];
  const r = gh(['pr', 'checks', String(number), '--json', 'name,workflow,event,state,bucket']);
  let rows: { name: string; workflow: string; bucket: string }[] = [];
  try {
    rows = JSON.parse(r.stdout);
  } catch {
    // Said below.
  }
  if (!rows.length) throw new Error(`can't read GitHub's checks on pull request ${number}: ${r.stderr?.trim() || r.error?.message || 'none listed'}`);

  const named = (name: string, workflow?: string) => (workflow ? `${workflow} / ${name}` : name);
  const running = [
    ...rollup.filter((c) => (c.context ? c.state === 'PENDING' || c.state === 'EXPECTED' : c.status !== 'COMPLETED')).map((c) => c.context ?? named(c.name!, c.workflowName)),
    ...rows.filter((c) => c.bucket === 'pending').map((c) => named(c.name, c.workflow)),
  ];
  const failed = rows.filter((c) => !['pass', 'skipping', 'pending'].includes(c.bucket)).map((c) => named(c.name, c.workflow));
  return [
    ...[...new Set(running)].map((name) => ({ what: `GitHub check "${name}" hasn't finished`, next: `gh pr checks ${number} --watch && ${rerun}` })),
    ...[...new Set(failed)].map((name) => ({ what: `GitHub check "${name}" failed`, next: `gh pr checks ${number}` })),
  ];
}

/** Checks can take a moment to show up, so none at all gets a second look. Only the tests shorten the wait. */
function checksOn(pr: PullRequest): Check[] {
  if (pr.statusCheckRollup?.length) return pr.statusCheckRollup;
  const set = Number(process.env['CLUD_BUG_CHECKS_WAIT_MS'] ?? 20_000);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, set >= 0 && set < 20_000 ? set : 20_000);
  return view(String(pr.number)).statusCheckRollup ?? [];
}

/** The record as a note on the landed commit and the reviewed one. A note already there stays. */
function writeNotes(repo: string, chain: Review[], merged: string, owner: string | null, letThrough: Finding[]): void {
  const [latest, ...before] = chain;
  const record = JSON.stringify({ ...latest, owner, ...(owner ? { let_through: letThrough } : {}), before }, null, 2);
  for (const commit of [merged, latest!.commit]) {
    if (git(repo, ['notes', '--ref=clud-bug', 'show', commit]).ok) continue;
    const r = git(repo, ['notes', '--ref=clud-bug', 'add', '-F', '-', commit], record);
    if (!r.ok) throw new Error(r.err);
  }
}

/** What the hook couldn't save about these reviews, such as a later, different answer. */
function showProblems(repo: string, chain: Review[]): void {
  for (const line of problems(repo).filter((l) => chain.some((r) => l.includes(r.review)))) console.error(`clud-bug: ${line}`);
}

function refuse(number: number, refusals: Refusal[]): never {
  const list = refusals
    .map((r) => [`- ${r.what}.`, ...(r.first ? [r.first] : []), `Next: ${r.next}`, ...(r.then ? [`Then ${r.then}.`] : [])].join('\n  '))
    .join('\n');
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
  fetch(repo);
  const pr = view(name);
  const { number, headRefOid: head, baseRefName: branch } = pr;
  if (!git(repo, ['cat-file', '-e', `${head}^{commit}`]).ok) fetch(repo, `refs/pull/${number}/head`);

  const flags = [
    ...(values.merge ? ['--merge'] : []),
    ...(['owner', 'subject', 'body-file'] as const).flatMap((k) => (values[k] === undefined ? [] : [`--${k} ${quote(values[k])}`])),
  ];
  const rerun = ['clud-bug land', number, ...flags].join(' ');
  const note = (chain: Review[], merged: string, letThrough: Finding[]) => {
    try {
      writeNotes(repo, chain, merged, letThrough.length ? owner! : null, letThrough);
    } catch (e) {
      throw new Error(`pull request ${number} merged as ${merged}, but its note could not be written (${(e as Error).message}). Run: ${rerun}`);
    }
  };

  if (pr.state === 'MERGED') {
    const merged = pr.mergeCommit!.oid;
    const v = verdict(repo, `${merged}^1`, head, settingsOf(repo, branch), owner, rerun);
    if (v.refusals.length) refuse(number, v.refusals);
    if (v.chain) note(v.chain, merged, v.letThrough);
    console.log(`Pull request ${number} had already merged as ${merged}. ${v.chain ? 'Its note is written.' : 'It changes no files, so it needs no note.'}`);
    return;
  }
  if (pr.state !== 'OPEN') refuse(number, [{ what: `it is ${pr.state.toLowerCase()}`, next: `gh pr reopen ${number}` }]);

  const refusals: Refusal[] = [];
  let v: Verdict | null = null;
  let base = head;
  const newer = neverPushed(repo, head);
  const ahead = newer && `commit ${short(newer.commit)}, which builds on this one, was reviewed as ${newer.review} but isn't on GitHub`;
  /** The landing branch this repository's settings name, as far as they can say. */
  const lands = () => {
    try {
      return readSettings(repo, head).lands;
    } catch {
      return 'dev';
    }
  };
  try {
    const settings = settingsOf(repo, branch, head);
    const named = branch === 'dev' ? namedBesideDev(repo, head) : undefined;
    if (named) refusals.push({ what: `it goes into dev, but ${named} is the landing branch`, next: `gh pr edit ${number} --base ${named}` });
    if (settings.repairs) console.log(REPAIRS(branch));
    base = gitOut(repo, ['rev-parse', settings.ref]);
    const { files, landed } = coverage(repo, base, null, head);
    const wrong = [...files, ...landed].includes(SETTINGS_PATH) ? wrongSettings(repo, branch, head) : null;
    if (wrong) {
      refusals.push({ what: `the change to ${SETTINGS_PATH} can't land: ${wrong}`, first: `Fix the file and commit. ${inPlace(head)}`, next: `clud-bug review ${head}` });
    }
    v = verdict(repo, base, head, settings, owner, rerun);
    refusals.push(...v.refusals);
  } catch (e) {
    // Git stopping, or a damaged file, says nothing about the branch.
    if (e instanceof GitStopped || e instanceof Damaged) throw e;
    refusals.push({
      what: `it goes into ${branch}, which can't be landed into (${(e as Error).message})`,
      next: `gh pr edit ${number} --base ${lands()}`,
    });
  }
  // With nothing else in the way, it is worth waiting for checks that haven't shown up.
  const checks = refusals.length ? (pr.statusCheckRollup ?? []) : checksOn(pr);
  refusals.push(...checkRefusals(checks, number, rerun));
  const held = newer ? openIn(repo, base, newer.commit).open.filter((o) => o.finding.blocks) : [];
  const holds = held.length ? `, and a blocking finding is still open there: ${held.map((o) => at(o.finding)).join('; ')}` : '';
  if (newer && refusals.length) {
    refusals.unshift(holds
      ? { what: ahead! + holds, first: `If it belongs to this pull request, fix that before you push it. ${inPlace(newer.commit)}`, next: `clud-bug review ${newer.commit} --after ${held[0]!.review}` }
      : {
        what: ahead!,
        first: `If it belongs to this pull request, push it first. Everything below is about ${short(head)}, without it.`,
        next: `git push ${pr.isCrossRepository ? "<the fork's remote>" : 'origin'} ${quote(`${newer.commit}:refs/heads/${pr.headRefName}`)}`,
        then: `run ${rerun}`,
      });
  }
  if (v?.chain) showProblems(repo, v.chain);
  if (refusals.length || !v) refuse(number, refusals);
  if (!checks.length) console.log('GitHub ran no checks on this commit.');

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
    try {
      fetch(repo);
    } catch (e) {
      console.error(`clud-bug: ${(e as Error).message}`);
    }
    note(v.chain, merged, v.letThrough);
  } else console.log('It changes no files, so it needed no review.');
  if (ahead) console.log(`Left out of this merge: ${ahead}${holds}.`);
  const rest = [...new Map(v.open.filter((f) => !f.blocks).map((f) => [JSON.stringify(f), f])).values()];
  if (rest.length) console.log(`File these:\n${rest.map((f) => `- ${at(f)}`).join('\n')}`);
}
