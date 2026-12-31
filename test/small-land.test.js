// `land`, `check`, and `init`, run as commands against a bare origin and a stand-in gh.
// Needs `npm run build` first: this runs dist/main.js.

import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, test, vi } from 'vitest';
import { answer, change, cleanUp, commit, gh, git, MAIN, moveDev, pr, review, reviewed, run, setGh, SETTINGS, temp, world, write } from './small-kit.js';

// Each test starts many processes, and the machine may be busy.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

afterAll(cleanUp);

const bug = { file: 'b.txt', line: 1, breaks: 'wrong total', sure: 'certain', blocks: true };
const nit = { ...bug, breaks: 'odd name', blocks: false };
const merges = (w) => gh(w).calls.filter((c) => c[1] === 'merge');
const note = (w, sha) => JSON.parse(git(w.repo, 'notes', '--ref=clud-bug', 'show', sha));
const noNotes = (w) => expect(git(w.repo, 'notes', '--ref=clud-bug', 'list')).toBe('');
const devTip = (w) => git(w.origin, 'rev-parse', 'dev');
/** The pull request's commit, as GitHub has it. */
const tip = (w) => git(w.origin, 'rev-parse', 'feat');

/** `land 1` refuses, says `what`, and merges nothing. */
function refuses(w, what, ...args) {
  const before = devTip(w);
  const r = run(w, 'land', '1', ...args);
  expect(r.status, r.stdout).toBe(1);
  expect(r.stderr).toMatch(/clud-bug: not landing pull request 1:\n- /);
  for (const expected of [what].flat()) expect(r.stderr).toContain(expected);
  expect(merges(w)).toEqual([]);
  expect(devTip(w)).toBe(before);
  return r.stderr;
}
function lands(w, ...args) {
  const r = run(w, 'land', ...(args.length ? args : ['1']));
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
}

describe('a reviewed change', () => {
  test('is squashed at the exact commit, noted on both commits, with the small findings to file', () => {
    const w = world();
    const head = change(w);
    const { id } = reviewed(w, ['HEAD'], [{ findings: [nit] }]);
    const start = git(w.repo, 'rev-parse', 'origin/dev');
    const out = lands(w);
    expect(merges(w)).toEqual([['pr', 'merge', '1', '--squash', '--match-head-commit', head]]);
    expect(out).toContain(`Merged pull request 1 into dev as ${devTip(w)}.`);
    expect(out).toContain('GitHub ran no checks on this commit.');
    expect(out).toContain('File these:\n- b.txt:1 odd name');
    for (const sha of [head, devTip(w)]) {
      expect(note(w, sha)).toMatchObject({
        review: id, commit: head, start, files: ['b.txt'], result: 'findings',
        findings: [nit], reason: null, after: null, owner: null, before: [],
        reviewers: [{ agent: `agent-${id}-1`, role: 'reviewer', model: null }],
      });
    }
  });

  test('takes --merge, --subject, and --body-file, and a branch name', () => {
    const w = world();
    change(w);
    reviewed(w);
    const body = join(temp(), 'body.txt');
    writeFileSync(body, 'why');
    lands(w, 'feat', '--merge', '--subject', 'Add b', '--body-file', body);
    expect(merges(w)[0]).toContain('--merge');
    expect(merges(w)[0]).not.toContain('--squash');
    expect(gh(w).prs[1].body).toBe('why');
    expect(git(w.origin, 'log', '-1', '--format=%s', 'dev')).toBe('Add b');
  });

  test('lands after the landing branch was merged into it, more than once', () => {
    const w = world();
    change(w);
    const { id } = reviewed(w);
    for (const file of ['x.txt', 'y.txt']) {
      moveDev(w, { [file]: 'x\n' });
      git(w.repo, 'fetch', '-q');
      git(w.repo, 'merge', '-q', '--no-edit', 'origin/dev');
      git(w.repo, 'push', '-q', 'origin', 'HEAD:feat');
    }
    lands(w);
    expect(note(w, devTip(w)).review).toBe(id);
  });

  test('shows the lines the hook left about the reviews being landed, and no others', () => {
    const w = world();
    change(w);
    const { briefs, numbers } = reviewed(w);
    answer(w, briefs[0], { findings: [nit] }, 'another-agent');
    write(w.repo, { '.git/clud-bug/problems.log': `${readFileSync(join(w.repo, '.git/clud-bug/problems.log'), 'utf8')}an unrelated line about cb-000000-1\n` });
    const r = run(w, 'land', '1');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain(`a later answer for ${numbers[0]} was not saved`);
    expect(r.stderr).not.toContain('unrelated');
  });
});

describe('land judges by what GitHub has now', () => {
  test('a commit pushed after the review, with the second look to ask for', () => {
    const w = world();
    change(w);
    const { id } = reviewed(w);
    const head = change(w, { 'c.txt': 'x\n' });
    refuses(w, [`commit ${head.slice(0, 10)} has no review.`, `Next: clud-bug review ${head} --after ${id}`]);
  });

  test('settings that changed on origin, which this clone has not seen', () => {
    const w = world();
    const head = change(w);
    reviewed(w);
    moveDev(w, { [SETTINGS]: JSON.stringify({ lands: 'dev', since: w.since, risky: { '*.txt': 'money' } }) });
    refuses(w, ['had 1 reviewer, Beetle, and this needs 2, with Wasp (money).', `Next: clud-bug review ${head} --second 'money'`]);
    reviewed(w, ['HEAD', '--second', 'money']);
    lands(w);
  });
});

describe('land refuses', () => {
  test('main, whatever was reviewed', () => {
    const w = world();
    change(w);
    reviewed(w);
    pr(w, { base: 'main' });
    refuses(w, ['main and master are refused', 'Next: gh pr edit 1 --base dev']);
  });

  test('a base that is not the landing branch', () => {
    const w = world();
    change(w);
    reviewed(w);
    git(w.repo, 'push', '-q', 'origin', 'origin/dev:refs/heads/other');
    pr(w, { base: 'other' });
    refuses(w, ["it goes into other, which can't be landed into (its settings don't name it)", 'Next: gh pr edit 1 --base dev']);
  });

  test('a commit with no review, and every other reason at the same time', () => {
    const w = world();
    const head = change(w);
    pr(w, { checks: [{ name: 'ci', workflowName: 'w', status: 'COMPLETED', conclusion: 'FAILURE' }] });
    refuses(w, [`has no review.\n  Next: clud-bug review ${head}\n`, 'GitHub check "w / ci" failed.\n  Next: gh pr checks 1']);
  });

  test('a merge that carries an edit of its own', () => {
    const w = world();
    change(w);
    reviewed(w);
    moveDev(w, { 'x.txt': 'x\n' });
    git(w.repo, 'fetch', '-q');
    git(w.repo, 'merge', '-q', '--no-commit', 'origin/dev');
    commit(w.repo, { 'sneaked.txt': 'x\n' });
    git(w.repo, 'push', '-q', 'origin', 'HEAD:feat');
    refuses(w, 'has no review');
  });

  test('a clean merge of some other branch', () => {
    const w = world();
    change(w);
    reviewed(w);
    git(w.repo, 'checkout', '-qb', 'side', 'origin/dev');
    commit(w.repo, { 's.txt': 'x\n' });
    git(w.repo, 'checkout', '-q', 'feat');
    git(w.repo, 'merge', '-q', '--no-edit', 'side');
    git(w.repo, 'push', '-q', 'origin', 'HEAD:feat');
    refuses(w, 'has no review');
  });

  test('a file list that does not match the change', () => {
    const w = world();
    const head = change(w);
    const { numbers } = reviewed(w);
    const path = join(w.repo, '.git', 'clud-bug', `${numbers[0]}.brief.json`);
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), files: [] }));
    refuses(w, ["covered don't match the change now", `Next: clud-bug review ${head}`]);
  });

  test('the same agent counted twice', () => {
    const w = world();
    change(w);
    const { briefs, id } = review(w, 'HEAD', '--second', 'money');
    briefs.forEach((b) => answer(w, b, {}, 'one-agent'));
    refuses(w, [`the same agent answered as both Beetle and Wasp for review ${id}.`, 'give each brief its own agent']);
  });

  test('a risky change, where Beetle and Wasp are named on the briefs and the one without an answer is named', () => {
    const w = world({ settings: { risky: { '*.txt': 'money' } } });
    change(w);
    const r = run(w, 'review', 'HEAD');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.match(/^===== brief .*$/gm)).toEqual([
      '===== brief 1 of 2, for Beetle: send it whole to its own `reviewer` agent =====',
      '===== brief 2 of 2, for Wasp: send it whole to its own `reviewer` agent =====',
    ]);
    const [first, second] = r.stdout.trim().split(/^===== brief .*$/m).map((s) => s.trim()).filter(Boolean);
    const number = /^\[clud-bug review (\S+)\]/.exec(second)[1];
    answer(w, first);
    const said = refuses(w, `Wasp, reviewer ${number}, has no answer that counts (no answer yet; if it did answer, `);
    expect(said).not.toContain('Beetle');
  });

  test('a reviewer with no answer', () => {
    const w = world();
    change(w);
    const { numbers } = review(w, 'HEAD');
    refuses(w, [`Beetle, reviewer ${numbers[0]}, has no answer that counts (no answer yet; if it did answer, `, 'send each brief to a new agent']);
  });

  /** A review whose only saved answer is a refused file that names no reviewer. */
  function nameless() {
    const w = world();
    const head = change(w);
    const { id, numbers } = review(w, 'HEAD');
    writeFileSync(join(w.repo, '.git', 'clud-bug', `${numbers[0]}.refused.json`), '{"report": null}');
    return { w, head, id, number: numbers[0] };
  }

  test('a saved file with no number, naming the reviewer all the same', () => {
    const { w, head, number } = nameless();
    refuses(w, [`Beetle, reviewer ${number}, has no answer that counts (`, `Next: clud-bug review ${head}\n`]);
  });

  test('a second look after a saved file with no number, naming the reviewer all the same', () => {
    const { w, id, number } = nameless();
    const r = run(w, 'review', change(w, { 'b.txt': 'more\n' }), '--after', id);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`${id} is not reviewed, so there is nothing to take a second look after (Beetle, reviewer ${number}: `);
  });

  test('a damaged refused answer, which is said to be damaged and named', () => {
    const { w, id, number } = nameless();
    const file = join(w.repo, '.git', 'clud-bug', `${number}.refused.json`);
    refuses(w, `has no answer that counts (${file} is damaged; delete it)`);
    const r = run(w, 'review', change(w, { 'b.txt': 'more\n' }), '--after', id);
    expect(r.stderr).toContain(`Beetle, reviewer ${number}: ${file} is damaged; delete it`);
  });

  test.each(['null', '{}', '{"number": "cb'])('a damaged brief file holding %s, which is said plainly and never counts', (damage) => {
    const w = world();
    change(w);
    const { id, numbers, briefs } = reviewed(w);
    const file = join(w.repo, '.git', 'clud-bug', `${numbers[0]}.brief.json`);
    writeFileSync(file, damage);
    for (const args of [['land', '1'], ['review', 'HEAD', '--after', id]]) {
      const r = run(w, ...args);
      expect(r.status, r.stdout).toBe(1);
      expect(r.stderr).toMatch(/^clud-bug: \S+\.brief\.json is damaged, so review cb-[0-9a-f]{6} can't be read\. /);
      expect(r.stderr).toContain(file);
      expect(r.stderr).toContain('then delete it and ask for a new review');
    }
    expect(merges(w)).toEqual([]);
    answer(w, briefs[0], {}, 'another');
    expect(readFileSync(join(w.repo, '.git', 'clud-bug', 'problems.log'), 'utf8')).toContain(`${file} is damaged`);
  });

  test('the reason given is the latest one', () => {
    const w = world();
    change(w);
    const { briefs, id } = review(w, 'HEAD');
    const nothing = () => 'All good.';
    const extra = (n) => `\`\`\`json\n${JSON.stringify({ review: n, not_checked: [], findings: [], severity: 'low' })}\n\`\`\``;
    for (const [report, why] of [[nothing, "doesn't end with a JSON block"], [extra, 'a key we don\'t know: "severity"'], [nothing, "doesn't end with a JSON block"]]) {
      answer(w, briefs[0], report, 'first');
      expect(refuses(w, 'has no answer that counts (')).toMatch(new RegExp(`has no answer that counts \\([^\n]*${why}`));
      expect(run(w, 'review', 'HEAD', '--after', id).stderr).toContain(why);
    }
  });

  test('a part that was not checked', () => {
    const w = world();
    change(w);
    reviewed(w, ['HEAD'], [{ not_checked: ['b.txt'] }]);
    refuses(w, 'has no answer that counts (not checked: b.txt)');
  });

  test('a closed pull request', () => {
    const w = world();
    change(w);
    pr(w, { state: 'CLOSED' });
    refuses(w, 'it is closed.\n  Next: gh pr reopen 1');
  });
});

describe('a blocking finding', () => {
  const open = () => {
    const w = world();
    change(w);
    const r = reviewed(w, ['HEAD'], [{ findings: [bug] }]);
    return { w, ...r };
  };

  test('refuses', () => {
    const { w, id } = open();
    refuses(w, ['blocking finding still open: b.txt:1 wrong total.', `Next: clud-bug review ${tip(w)} --after ${id}`, '--owner "<their words>"']);
  });

  test("goes through with the owner's words, which are saved", () => {
    const { w } = open();
    lands(w, '1', '--owner', 'ship it');
    expect(note(w, devTip(w))).toMatchObject({ owner: 'ship it', findings: [bug] });
  });

  test("is all the owner's words let through", () => {
    const { w } = open();
    pr(w, { checks: [{ context: 'lint', state: 'ERROR' }] });
    expect(refuses(w, 'GitHub check "lint" failed', '--owner', 'ship it')).not.toContain('wrong total');
  });

  test('stays open when the same commit is reviewed again', () => {
    const w = world();
    change(w);
    // The first review has a gap, so the second one is the better of the two.
    reviewed(w, ['HEAD'], [{ findings: [bug], not_checked: ['b.txt'] }]);
    reviewed(w);
    refuses(w, 'blocking finding still open');
  });

  test('closes with a second look at the fix, and the note holds both', () => {
    const { w, id } = open();
    const head = change(w, { 'b.txt': 'fixed\n' });
    reviewed(w, ['HEAD', '--after', id], [{ earlier: [{ n: 1, status: 'fixed' }] }]);
    lands(w);
    expect(note(w, head)).toMatchObject({ after: id, result: 'clean', before: [{ review: id, findings: [bug] }] });
  });
});

describe('a missing reason', () => {
  const big = 'x\n'.repeat(20);
  const keeps = { base: { 'docs/decisions-branches/dev.md': 'x\n' } };
  const open = (reason) => {
    const w = world(keeps);
    change(w, { 'b.js': big });
    const r = reviewed(w, ['HEAD'], [{ reason }]);
    return { w, ...r };
  };

  test('refuses', () => {
    const { w, id } = open({ status: 'missing' });
    refuses(w, ["the change doesn't say why it was made.", 'Add a file in docs/decisions-branches/ and commit.', `Next: clud-bug review ${tip(w)} --after ${id}`]);
  });

  test.each([{ status: 'written' }, { status: 'not needed', why: 'generated' }])('%o lands', (reason) => {
    lands(open(reason).w);
  });

  test('is asked about again in a second look, whose answer counts', () => {
    const { w, id } = open({ status: 'missing' });
    change(w, { 'c.txt': 'x\n' });
    const { briefs } = review(w, 'HEAD', '--after', id);
    expect(briefs[0]).toContain('does the change say why it was made?');
    answer(w, briefs[0], { reason: { status: 'written' } });
    lands(w);
  });

  test('is not asked again once a decision file is in the fix', () => {
    const { w, id } = open({ status: 'missing' });
    change(w, { 'docs/decisions-branches/feat.md': 'why\n' });
    const { briefs } = reviewed(w, ['HEAD', '--after', id]);
    expect(briefs[0]).not.toContain('say why');
    lands(w);
  });

  test('is asked in a second look when the fix is what makes one needed', () => {
    const w = world(keeps);
    change(w);
    const { id } = reviewed(w);
    change(w, { 'b.js': big });
    expect(review(w, 'HEAD', '--after', id).briefs[0]).toContain('say why');
  });

  test('refuses when a reason became needed and nobody was asked', () => {
    const w = world();
    const head = change(w, { 'b.js': big });
    reviewed(w);
    moveDev(w, { 'docs/decisions-branches/dev.md': 'x\n' });
    refuses(w, ['the change needs a reason and no reviewer was asked for one.', `Next: clud-bug review ${head}`]);
  });
});

test('a newer review that gives the reason counts, over 2 looks that say it is missing', () => {
  const w = world({ base: { 'docs/decisions-branches/dev.md': 'x\n' } });
  change(w, { 'b.js': 'x\n'.repeat(20) });
  const { id } = reviewed(w, ['HEAD'], [{ reason: { status: 'missing' } }]);
  change(w, { 'c.txt': 'x\n' });
  reviewed(w, ['HEAD', '--after', id], [{ reason: { status: 'missing' } }]);
  refuses(w, "the change doesn't say why it was made");
  reviewed(w, ['HEAD'], [{ reason: { status: 'written' } }]);
  lands(w);
});

describe("GitHub's checks", () => {
  const ran = (conclusion, startedAt, status = 'COMPLETED') => ({ name: 'ci', workflowName: 'w', status, conclusion, startedAt });
  const open = (checks) => {
    const w = world();
    change(w);
    reviewed(w);
    pr(w, { checks });
    return w;
  };

  test.each([
    ['failed', [ran('FAILURE', '2')], 'GitHub check "w / ci" failed'],
    ['was cancelled', [ran('CANCELLED', '2')], 'failed'],
    ['is still running', [ran('', '2', 'IN_PROGRESS')], 'GitHub check "w / ci" hasn\'t finished.\n  Next: gh pr checks 1 --watch && clud-bug land 1'],
    ['failed on its latest run', [ran('FAILURE', '2'), ran('SUCCESS', '1')], 'failed'],
    ['is a pending status', [{ context: 'deploy', state: 'PENDING' }], "hasn't finished"],
  ])('refuse one that %s', (_, checks, what) => {
    refuses(open(checks), what);
  });

  test('pass when the latest of each passed or was skipped', () => {
    const w = open([ran('SUCCESS', '2'), ran('FAILURE', '1'), { name: 'x', status: 'COMPLETED', conclusion: 'SKIPPED' }, { context: 'deploy', state: 'SUCCESS' }]);
    expect(lands(w)).not.toContain('ran no checks');
  });
});

describe('the merge and the note', () => {
  const ready = () => {
    const w = world();
    const head = change(w);
    reviewed(w);
    return { w, head };
  };
  const button = (w, head) => {
    const r = spawnSync('gh', ['pr', 'merge', '1', '--merge', '--match-head-commit', head], { env: w.env, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
  };

  test('says so when GitHub does not merge, and writes no note', () => {
    const { w } = ready();
    pr(w, { refuse: 'Pull request is not mergeable' });
    const r = run(w, 'land', '1');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('GitHub did not merge pull request 1: Pull request is not mergeable. Run: gh pr view 1');
    noNotes(w);
  });

  test('trusts GitHub over gh when the merge went through anyway', () => {
    const { w, head } = ready();
    pr(w, { failAfter: 'could not delete the branch' });
    lands(w);
    expect(note(w, head).commit).toBe(head);
  });

  test('says what to run when the note cannot be written, and that writes only the note', () => {
    const { w, head } = ready();
    write(w.repo, { '.git/refs/notes/clud-bug.lock': '' });
    const r = run(w, 'land', '1');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/merged as \w+, but its note could not be written \([\s\S]*Run: clud-bug land 1/);
    rmSync(join(w.repo, '.git/refs/notes/clud-bug.lock'));
    expect(lands(w)).toMatch(/had already merged as \w+. Its note is written./);
    expect(merges(w)).toHaveLength(1);
    expect(note(w, head).commit).toBe(head);
    expect(note(w, devTip(w)).commit).toBe(head);
    // Once more changes nothing.
    const notes = git(w.repo, 'rev-parse', 'refs/notes/clud-bug');
    lands(w);
    expect(git(w.repo, 'rev-parse', 'refs/notes/clud-bug')).toBe(notes);
  });

  test("writes a missing note for a merge made with GitHub's button, but only for a review that holds up", () => {
    const good = ready();
    button(good.w, good.head);
    lands(good.w);
    expect(note(good.w, good.head).commit).toBe(good.head);

    const w = world();
    button(w, change(w));
    const r = run(w, 'land', '1');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('has no review');
    noNotes(w);
  });

  test('a pull request that changes no files needs no review', () => {
    const w = world();
    change(w, {});
    expect(lands(w)).toContain('It changes no files, so it needed no review.');
    noNotes(w);
  });
});

describe('check', () => {
  test('lists, with who wrote them, the commits with no record, and no others', () => {
    const w = world();
    change(w);
    reviewed(w);
    lands(w);
    // Switching on came after `since` and has no record.
    let r = run(w, 'check');
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/^On dev, with no record:\n\w+ {2}Tess {2}\S+ {2}switch on\n$/);

    // A commit that changes no files stays out.
    moveDev(w, {});
    const direct = moveDev(w, { 'd.txt': 'x\n' });
    r = run(w, 'check');
    expect(r.stdout.split('\n').filter(Boolean)).toHaveLength(3);
    expect(r.stdout).toContain(direct.slice(0, 7));

    // So do the side commits of a merge.
    git(w.repo, 'checkout', '-qb', 'side', 'origin/dev');
    commit(w.repo, { 's.txt': 'x\n' }, 'side work');
    git(w.repo, 'checkout', '-qb', 'tmp', 'origin/dev');
    git(w.repo, 'merge', '-q', '--no-ff', '-m', 'button merge', 'side');
    git(w.repo, 'push', '-q', 'origin', 'HEAD:dev');
    r = run(w, 'check');
    expect(r.stdout).toContain('button merge');
    expect(r.stdout).not.toContain('side work');
  });

  test('exits 0 when every commit has a record', () => {
    const w = world();
    git(w.repo, 'notes', '--ref=clud-bug', 'add', '-m', '{}', 'origin/dev');
    expect(run(w, 'check')).toMatchObject({ status: 0, stdout: 'Every commit on dev has a record.\n' });
  });

  test('says when the repository is not switched on', () => {
    const w = world({ settings: null });
    expect(run(w, 'check').stderr).toContain('not switched on. Run: clud-bug init');
  });
});

describe('switching on a landing branch that is not dev', () => {
  const landsOn = 'release/next';
  /** A repository with no settings anywhere, and pull request 1 holding what `init --lands` wrote. */
  function switching(keepDev) {
    const w = world({ settings: null });
    git(w.repo, 'push', '-q', 'origin', `dev:refs/heads/${landsOn}`);
    git(w.repo, 'checkout', '-qb', 'switch-on', `origin/${landsOn}`);
    if (!keepDev) {
      git(w.origin, 'branch', '-qD', 'dev');
      git(w.repo, 'branch', '-qD', 'dev');
      git(w.repo, 'fetch', '-q', '--prune');
    }
    const init = run(w, 'init', '--lands', landsOn);
    expect(init.stdout, init.stderr).toContain(`Commit it and land it on ${landsOn}.`);
    commit(w.repo, {}, 'Switch on clud-bug');
    git(w.repo, 'push', '-q', 'origin', 'switch-on');
    pr(w, { base: landsOn, head: 'switch-on' });
    return w;
  }

  test.each([['beside an unswitched dev', true], ['with no dev at all', false]])('lands with 2 reviewers, then works as any other, %s', (_, keepDev) => {
    const w = switching(keepDev);
    expect(reviewed(w).briefs).toHaveLength(2);
    expect(lands(w, 'switch-on')).toContain(`into ${landsOn}`);
    git(w.repo, 'fetch', '-q');
    git(w.repo, 'checkout', '-qb', 'next-change', `origin/${landsOn}`);
    commit(w.repo, { 'c.txt': 'x\n' });
    git(w.repo, 'push', '-q', 'origin', 'next-change');
    setGh(w, (s) => (s.prs[2] = { base: landsOn, head: 'next-change' }));
    const next = reviewed(w);
    expect(next.briefs).toHaveLength(1);
    expect(next.briefs[0]).toContain(`(merge base with origin/${landsOn})`);
    expect(lands(w, '2')).toContain(`into ${landsOn}`);
    expect(run(w, 'check').stdout).toContain(`Every commit on ${landsOn} has a record.`);
  });

  test.each(['dev', 'join'])('is refused where %s is the landing branch already', (has) => {
    const w = world(has === 'dev' ? {} : { settings: null });
    if (has === 'join') {
      git(w.repo, 'checkout', '-qb', 'join', 'dev');
      commit(w.repo, { [SETTINGS]: JSON.stringify({ lands: 'join', since: w.since }) });
      git(w.repo, 'push', '-q', 'origin', 'join');
    }
    git(w.repo, 'push', '-q', 'origin', 'dev:refs/heads/staging');
    git(w.repo, 'checkout', '-qb', 'takeover', 'dev');
    commit(w.repo, { [SETTINGS]: JSON.stringify({ lands: 'staging', since: w.since }) });
    git(w.repo, 'push', '-q', 'origin', 'takeover');
    pr(w, { base: 'staging', head: 'takeover' });
    reviewed(w);
    refuses(w, "it goes into staging, which can't be landed into");
  });
});

describe('a git that is slow or stopped', () => {
  const real = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  /** Puts `first` in front of every git that clud-bug runs from here on. */
  function shim(w, first) {
    const path = join(w.root, 'bin', 'git');
    writeFileSync(path, `#!/bin/sh\n${first}\nexec '${real}' "$@"\n`);
    chmodSync(path, 0o755);
  }

  test('a fetch of 25 seconds is waited for', () => {
    const w = world();
    shim(w, '[ "$3" = fetch ] && sleep 25');
    const r = run(w, 'check');
    // It got past the fetch and read the branch: the switch-on commit has no record.
    expect(r.stderr).toBe('');
    expect(r.stdout).toContain('On dev, with no record:');
  });

  test.each([['check'], ['init'], ['land', '1']])('%s names what stopped its fetch', (...args) => {
    const w = world();
    shim(w, '[ "$3" = fetch ] && kill -TERM $$');
    const r = run(w, ...args);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/git fetch.*was stopped by SIGTERM/);
  });

  test('a command that was stopped is not read as a no', () => {
    const w = world();
    change(w);
    const { id } = reviewed(w);
    change(w, { 'c.txt': 'x\n' });
    shim(w, '[ "$4" = --is-ancestor ] && kill -TERM $$');
    const r = run(w, 'review', 'HEAD', '--after', id);
    expect(r.stderr).toContain('was stopped by SIGTERM');
    expect(r.stderr).not.toContain("doesn't build on");
  });
});

describe('init', () => {
  const read = (w) => JSON.parse(readFileSync(join(w.repo, SETTINGS), 'utf8'));

  test('writes the 3 settings and nothing else, from the branch on origin', () => {
    const w = world({ settings: null });
    const tip = moveDev(w, { 'x.txt': 'x\n' });
    const r = run(w, 'init');
    expect(r.status, r.stderr).toBe(0);
    expect(read(w)).toEqual({ lands: 'dev', since: tip, risky: {} });
    expect(git(w.repo, 'status', '--porcelain', '-uall')).toBe(`?? ${SETTINGS}`);
    expect(r.stdout).not.toContain('Dropped');
  });

  test('replaces an older file and says what it dropped', () => {
    const w = world({ settings: null });
    write(w.repo, { [SETTINGS]: JSON.stringify({ strict: true, model: 'x', risky: { 'db/**': 'data' } }) });
    expect(run(w, 'init').stdout).toContain('Dropped from the old file: strict, model');
    expect(read(w)).toMatchObject({ lands: 'dev', risky: { 'db/**': 'data' } });
  });

  test('never replaces a file with since, here or on the landing branch', () => {
    const w = world();
    git(w.repo, 'checkout', '-q', 'dev');
    expect(run(w, 'init').stderr).toContain('already has "since", so it is never replaced');
    rmSync(join(w.repo, SETTINGS));
    expect(run(w, 'init').status).toBe(1);
    expect(existsSync(join(w.repo, SETTINGS))).toBe(false);
  });

  test('refuses main, a branch origin does not have, and a file it cannot read', () => {
    const w = world({ settings: null });
    expect(run(w, 'init', '--lands', 'main').stderr).toContain('main and master are refused');
    expect(run(w, 'init', '--lands', 'join').stderr).toContain('origin has no join branch. Run: git push origin origin/main:refs/heads/join, or name');
    write(w.repo, { [SETTINGS]: '{ nope' });
    expect(run(w, 'init').stderr).toContain('is not a JSON object');
    expect(readdirSync(join(w.repo, '.claude/skills'))).toEqual(['.clud-bug.json']);
    expect(readFileSync(join(w.repo, SETTINGS), 'utf8')).toBe('{ nope');
  });
});

describe('what an older clud-bug left behind', () => {
  const hook = (command) => ({ matcher: 'Bash', hooks: [{ type: 'command', command }] });
  const OLD = '#!/bin/sh\n# clud-bug-pre-push-review v1\n';

  test('is named by init, each with what to do, and nothing is deleted', () => {
    const w = world({ settings: null });
    const left = {
      '.git/hooks/pre-push': OLD,
      '.git/hooks/pre-push.clud-bug-chained': '#!/bin/sh\nexit 0\n',
      '.github/workflows/clud-bug-review.yml': 'on: pull_request\n',
      '.github/workflows/clud-bug-audit.yml': 'on: push\n',
      '.claude/settings.json': JSON.stringify({ hooks: { PostToolUse: [hook('# clud-bug-local-review v3\nnpx clud-bug@next review-prompt')] } }),
    };
    write(w.repo, left);
    const r = run(w, 'init');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('.git/hooks/pre-push: delete it, then rename pre-push.clud-bug-chained back to pre-push');
    expect(r.stdout).toContain('.github/workflows/clud-bug-audit.yml: delete it');
    expect(r.stdout).toContain('.github/workflows/clud-bug-review.yml: delete it');
    expect(r.stdout).toContain('.claude/settings.json: delete the hook that calls clud-bug');
    for (const [path, body] of Object.entries(left)) expect(readFileSync(join(w.repo, path), 'utf8')).toBe(body);
  });

  test('is found in the hooks folder git is set to use', () => {
    const w = world({ settings: null });
    git(w.repo, 'config', 'core.hooksPath', '.husky');
    write(w.repo, { '.husky/pre-push': OLD });
    expect(run(w, 'init').stdout).toContain('.husky/pre-push: delete it\n');
  });

  test("is not made of other people's hooks and workflows, or of the hooks clud-bug uses now", () => {
    const w = world({ settings: null });
    write(w.repo, {
      '.git/hooks/pre-push': '#!/bin/sh\nnpm test\n',
      '.github/workflows/ci.yml': 'on: push\n',
      '.claude/settings.json': JSON.stringify({ hooks: { SubagentStop: [hook('clud-bug hook agent-finished || true')], PreToolUse: [hook('echo hi')] } }),
    });
    const r = run(w, 'init');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).not.toContain('older clud-bug');
  });
});

describe('init beside clud-bug 2.0 and unusual files', () => {
  const hook = (command) => ({ matcher: 'Bash', hooks: [{ type: 'command', command }] });

  test("does not call someone's own hooks old parts for naming clud-bug", () => {
    const w = world({ settings: null });
    write(w.repo, {
      '.git/hooks/pre-push': '#!/bin/sh\nclud-bug check\n',
      '.claude/settings.json': JSON.stringify({ hooks: { SubagentStop: [hook('node "/opt/bin/clud-bug.js" hook agent-finished')], PreToolUse: [hook('clud-bug check')] } }),
    });
    const r = run(w, 'init');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).not.toContain('older clud-bug');
  });

  test('still names the hooks an older version added', () => {
    const w = world({ settings: null });
    write(w.repo, { '.claude/settings.json': JSON.stringify({ hooks: { Stop: [hook('# clud-bug-attest v1 - completion row\nexit 0')] } }) });
    expect(run(w, 'init').stdout).toContain('.claude/settings.json: delete the hook that calls clud-bug');
  });

  test('works when pre-push is a folder and .github/workflows is a file', () => {
    const w = world({ settings: null });
    write(w.repo, { '.git/hooks/pre-push/keep': '', '.github/workflows': 'not a folder\n' });
    const r = run(w, 'init');
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(w.repo, SETTINGS))).toBe(true);
  });

  test('writes nothing when pre-push cannot be read', () => {
    const w = world({ settings: null });
    write(w.repo, { '.git/hooks/pre-push': '#!/bin/sh\n' });
    chmodSync(join(w.repo, '.git/hooks/pre-push'), 0);
    const r = run(w, 'init');
    expect(r.status, r.stdout).toBe(1);
    expect(r.stderr).toContain('pre-push');
    expect(existsSync(join(w.repo, SETTINGS))).toBe(false);
  });
});

describe('an old flag', () => {
  test.each([
    ['review --pending', ['review', '--pending']],
    ['init --commit', ['init', '--commit']],
    ['init --hook-trigger', ['init', '--hook-trigger', 'push']],
    ['init --hook-trigger', ['init', '--hook-trigger=both']],
  ])('%s gets told it is gone', (named, args) => {
    const r = run(world({ settings: null }), ...args);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`"${named}" is gone as of 2.0`);
    expect(r.stderr).toContain('/CHANGELOG.md#upgrading-from-an-older-version');
  });
});

describe('a blocking finding stays open until a later look in its own chain', () => {
  const found = (w) => reviewed(w, ['HEAD'], [{ findings: [bug] }]).id;

  test('though a later commit got a clean review', () => {
    const w = world();
    change(w);
    const a = found(w);
    change(w, { 'c.txt': 'x\n' });
    reviewed(w);
    refuses(w, ['blocking finding still open: b.txt:1 wrong total.', `Next: clud-bug review ${tip(w)} --after ${a}`]);
  });

  test('though the other review of that commit got a clean second look', () => {
    const w = world();
    change(w);
    const a = found(w);
    const b = reviewed(w).id;
    change(w, { 'b.txt': 'fixed\n' });
    const { briefs } = reviewed(w, ['HEAD', '--after', b], [{ earlier: [{ n: 1, status: 'fixed' }] }]);
    // The second look is told about everything open in the change.
    expect(briefs[0]).toContain('1. b.txt:1 wrong total');
    refuses(w, ['blocking finding still open', `Next: clud-bug review ${tip(w)} --after ${a}`]);
    reviewed(w, ['HEAD', '--after', a], [{ earlier: [{ n: 1, status: 'fixed' }] }]);
    lands(w);
  });

  test('when the commit on top has no review, which names that look', () => {
    const w = world();
    change(w);
    const a = found(w);
    change(w, { 'c.txt': 'x\n' });
    reviewed(w);
    const head = change(w, { 'd.txt': 'x\n' });
    refuses(w, [`Next: clud-bug review ${head} --after ${a}`]);
  });

  test("and the note holds what the owner's words let through", () => {
    const w = world();
    change(w);
    found(w);
    change(w, { 'c.txt': 'x\n' });
    reviewed(w);
    lands(w, '1', '--owner', 'ship it');
    expect(note(w, devTip(w))).toMatchObject({ owner: 'ship it', let_through: [bug] });
  });

  test('also from a review with a gap, which can be followed', () => {
    const w = world();
    change(w);
    const a = reviewed(w, ['HEAD'], [{ findings: [bug], not_checked: ['b.txt'] }]).id;
    change(w, { 'b.txt': 'fixed\n' });
    reviewed(w, ['HEAD', '--after', a], [{ earlier: [{ n: 1, status: 'fixed' }] }]);
    reviewed(w);
    lands(w);
  });
});

describe('a finding that arrives after the second look was asked for', () => {
  test('stays open, is listed for the next look, and closes there', () => {
    const w = world();
    change(w);
    const { briefs, id } = review(w, 'HEAD', '--second', 'money');
    answer(w, briefs[0], { findings: [bug] });
    change(w, { 'b.txt': 'fixed\n' });
    const second = reviewed(w, ['HEAD', '--after', id], [{ earlier: [{ n: 1, status: 'fixed' }] }]).id;
    const late = { ...bug, breaks: 'loses the order' };
    answer(w, briefs[1], { findings: [late] });
    const refused = refuses(w, ['blocking finding still open: b.txt:1 loses the order.', `Next: clud-bug review ${tip(w)} --after ${second}`]);
    expect(refused).not.toContain('wrong total');
    expect(refused).toContain(`Name the new commit in place of ${tip(w).slice(0, 10)}:`);
    const [out] = runPrinted(w, refused, change(w, { 'b.txt': 'fixed again\n' }));
    const next = out.slice(out.indexOf('[clud-bug review ')).trim();
    expect(next).toContain('1. b.txt:1 loses the order');
    expect(next).not.toContain('wrong total');
    answer(w, next, { earlier: [{ n: 1, status: 'fixed' }] });
    lands(w);
  });
});

/** Gives an unanswered review the id `to`, and returns its brief. */
function renumber(w, brief, to) {
  const from = /cb-[0-9a-f]{6}/.exec(brief)[0];
  const path = (id) => join(w.repo, '.git', 'clud-bug', `${id}-1.brief.json`);
  writeFileSync(path(to), readFileSync(path(from), 'utf8').replaceAll(from, to));
  rmSync(path(from));
  return brief.replaceAll(from, to);
}

// Looks that change no file share a commit, so nothing but `after` says which came last. Ids are random: both orders are tried.
test.each(['cb-000000', 'cb-ffffff'])('a late finding already fixed closes with a look and no file change, numbered %s', (number) => {
  const w = world();
  change(w);
  const { briefs, id } = review(w, 'HEAD', '--second', 'money');
  answer(w, briefs[0], { findings: [bug] });
  change(w, { 'b.txt': 'fixed\n' });
  reviewed(w, ['HEAD', '--after', id], [{ earlier: [{ n: 1, status: 'fixed' }] }]);
  answer(w, briefs[1], { findings: [{ ...bug, breaks: 'loses the order' }] });
  const refused = () => refuses(w, 'blocking finding still open: b.txt:1 loses the order.');
  const looks = (out) => out.slice(out.indexOf('[clud-bug review ')).trim();

  let [out] = runPrinted(w, refused());
  expect(looks(out)).toContain('1. b.txt:1 loses the order');
  expect(looks(out)).toContain('Nothing changed since');
  const first = renumber(w, looks(out), number);

  // A look that says it is still open leaves it open, and the next command still runs as printed.
  answer(w, first, { earlier: [{ n: 1, status: 'still open' }] });
  [out] = runPrinted(w, refused());
  answer(w, looks(out), { earlier: [{ n: 1, status: 'fixed' }] });
  // The same for a commit on top that has no review yet.
  const head = change(w, { 'c.txt': 'x\n' });
  [out] = runPrinted(w, refuses(w, `commit ${head.slice(0, 10)} has no review.`));
  answer(w, looks(out));
  lands(w);
});

test('after only the fix commit is amended, the first finding is open again', () => {
  const w = world();
  change(w);
  const { id } = reviewed(w, ['HEAD'], [{ findings: [bug] }]);
  change(w, { 'b.txt': 'fixed\n' });
  reviewed(w, ['HEAD', '--after', id], [{ earlier: [{ n: 1, status: 'fixed' }] }]);
  git(w.repo, 'commit', '-q', '--amend', '-m', 'fix, reworded');
  git(w.repo, 'push', '-qf', 'origin', 'HEAD:feat');
  const head = git(w.repo, 'rev-parse', 'HEAD');
  refuses(w, ['blocking finding still open: b.txt:1 wrong total.', `Next: clud-bug review ${head} --after ${id}`]);
});

describe('a refused answer that says something blocks', () => {
  const json = (value) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;
  const whole = (more) => (n) => json({ review: n, not_checked: [], findings: [bug], ...more });
  const broken = '{"file":"c.js","line":9,"breaks":"deletes every row","sure":"certain","blocks":true,}';
  const withBroken = (notChecked, ...findings) => (n) =>
    `\`\`\`json\n{"review":"${n}","not_checked":${JSON.stringify(notChecked)},"findings":[${[...findings.map((f) => JSON.stringify(f)), broken].join(',')}]}\n\`\`\``;
  const open = (report) => {
    const w = world();
    change(w);
    const r = review(w, 'HEAD');
    answer(w, r.briefs[0], report, 'first');
    return { w, ...r };
  };
  const item = (number) => new RegExp(`\\? refused answer ${number} [0-9a-f]{12} says something blocks`, 'g');
  const looks = (out) => out.slice(out.indexOf('[clud-bug review ')).trim();
  const rows = (brief) => brief.split('Earlier findings. Answer each one:')[1].split('\nEnd your')[0].trim().split('\n');
  /** A look after `id` answers every earlier finding with `status`; returns its brief. */
  function close(w, id, status = 'fixed') {
    const r = run(w, 'review', 'HEAD', '--after', id);
    expect(r.status, r.stderr).toBe(0);
    const brief = looks(r.stdout);
    answer(w, brief, { earlier: rows(brief).map((_, i) => ({ n: i + 1, status, why: 'looked' })) });
    return brief;
  }

  test.each([
    ['a brace in a string, then a finding that does not parse', withBroken(['the "{" case'], bug)],
    ['2 long findings before one that does not parse', withBroken([], { ...bug, breaks: 'y'.repeat(700) }, { ...bug, breaks: 'z'.repeat(700) })],
  ])('is shown whole, and 1 look closes it: %s', (_, report) => {
    const { w, id, numbers } = open(report);
    reviewed(w);
    const refused = refuses(w, ['deletes every row', `Next: clud-bug review ${tip(w)} --after ${id}`, '--owner "<their words>"']);
    expect(refused.match(item(numbers[0]))).toHaveLength(1);
    const brief = close(w, id);
    expect(rows(brief)).toHaveLength(1);
    expect(brief).toContain('deletes every row');
    lands(w);
  });

  test('is not closed by a look at an earlier, shorter one from the same agent', () => {
    const { w, id, briefs } = open(() => `{"file":"a.js","breaks":"typo","blocks":true,}\n${'x'.repeat(1200)}`);
    reviewed(w);
    close(w, id, 'not real');
    answer(w, briefs[0], () => broken, 'first');
    refuses(w, 'deletes every row');
  });

  test('stays closed when the agent then says something that blocks nothing', () => {
    const { w, id, briefs } = open(() => '{"file":"a.js","breaks":"typo","blocks":true,}');
    reviewed(w);
    close(w, id, 'not real');
    answer(w, briefs[0], () => 'Thanks.', 'first');
    lands(w);
  });

  test('is held when it mentions an answered finding, also after GitHub merged', () => {
    const w = world();
    change(w);
    const { briefs, id } = reviewed(w, ['HEAD'], [{ findings: [bug] }]);
    change(w, { 'b.txt': 'fixed\n' });
    reviewed(w, ['HEAD', '--after', id], [{ earlier: [{ n: 1, status: 'fixed' }] }]);
    answer(w, briefs[0], () => `The "wrong total" finding is fixed. New:\n${broken}`, `agent-${id}-1`);
    refuses(w, 'deletes every row');
    // Merged with GitHub's button instead: no note is written, and check still lists the commit.
    const head = git(w.repo, 'rev-parse', 'HEAD');
    expect(spawnSync('gh', ['pr', 'merge', '1', '--squash', '--match-head-commit', head], { env: w.env }).status).toBe(0);
    expect(run(w, 'land', '1').stderr).toContain('deletes every row');
    expect(run(w, 'check').stdout).toContain('merge 1');
  });

  test('2 in a row are 2 items, and the same text twice is 1', () => {
    const { w, id, briefs, numbers } = open(() => broken);
    answer(w, briefs[0], () => broken, 'first');
    answer(w, briefs[0], () => broken.replace('every row', 'one row'), 'first');
    reviewed(w);
    const refused = refuses(w, ['deletes every row', 'deletes one row']);
    expect(new Set(refused.match(item(numbers[0]))).size).toBe(2);
    const brief = close(w, id);
    expect(rows(brief)).toHaveLength(2);
    lands(w);
  });

  test.each([
    ['has a key we do not know', whole({ severity: 'high' })],
    ['has words after the block', (n) => `${whole()(n)}\nThat is all.`],
    ['has single quotes', () => "{'breaks': 'wrong total', 'blocks': True}"],
    ['has no quotes', () => 'blocks: true, wrong total'],
    ['has curly quotes', () => '{“breaks”: “wrong total”, “blocks”: true}'],
    ['is JSON inside a string', () => JSON.stringify(JSON.stringify(bug))],
    ['is prose', () => 'This BLOCKS landing: wrong total.'],
    ['says "blocks" is not false', () => '{"breaks": "wrong total", "blocks": falsely}'],
  ])('stays open after a clean review: the answer %s', (_, report) => {
    const { w, id, numbers } = open(report);
    reviewed(w);
    const refused = refuses(w, ['wrong total', `Next: clud-bug review ${tip(w)} --after ${id}`]);
    expect(refused.match(item(numbers[0]))).toHaveLength(1);
    const [out] = runPrinted(w, refused);
    expect(looks(out)).toMatch(item(numbers[0]));
    answer(w, looks(out), { earlier: [{ n: 1, status: 'not real', why: 'the total is right' }] });
    lands(w);
  });

  test('stays open for a later commit with a clean review, until the owner lets it through', () => {
    const { w, numbers } = open(whole({ severity: 'high' }));
    change(w, { 'c.txt': 'x\n' });
    reviewed(w);
    refuses(w, 'wrong total');
    lands(w, '1', '--owner', 'ship it');
    const kept = note(w, devTip(w));
    expect(kept.owner).toBe('ship it');
    expect(kept.let_through[0].breaks).toMatch(new RegExp(`^refused answer ${numbers[0]} .*wrong total`, 's'));
  });

  test('is still its own item when a readable answer sends the finding again', () => {
    const { w, id, briefs } = open(whole({ severity: 'high' }));
    answer(w, briefs[0], { findings: [bug] }, 'first');
    refuses(w, ['blocking finding still open: b.txt:1 wrong total.', 'says something blocks']);
    change(w, { 'b.txt': 'fixed\n' });
    expect(rows(close(w, id))).toHaveLength(2);
    lands(w);
  });

  test('is kept when it comes after a readable answer', () => {
    const { w, briefs, numbers } = open({});
    answer(w, briefs[0], whole({ severity: 'high' }), 'first');
    expect(run(w, 'review', 'HEAD').stderr).toContain(`the answer for ${numbers[0]} doesn't count`);
    expect(refuses(w, 'wrong total').match(item(numbers[0]))).toHaveLength(1);
  });

  test('that is very long is named by its path, and one that quotes the brief can still be looked at', () => {
    const { w, id, briefs, numbers } = open(() => 'x');
    answer(w, briefs[0], () => `${briefs[0]}\nThis blocks landing.`, 'first');
    answer(w, briefs[0], () => `${'x'.repeat(5_000_000)} "blocks": true`, 'first');
    reviewed(w);
    refuses(w, 'too long to show here; read all of it in ');
    const brief = close(w, id);
    expect(rows(brief)).toHaveLength(2);
    const [, path] = /read all of it in (\S+\.refused\.json)/.exec(brief);
    expect(readFileSync(path, 'utf8')).toContain('xxxxx \\"blocks\\": true');
    expect(path).toContain(numbers[0]);
    lands(w);
  });

  test.each([
    ['refused', () => 'This blocks landing: half \ud83d and \ude00 an emoji, and a whole \u{1F600}.'],
    ['readable', { findings: [{ ...bug, breaks: 'half \ud83d and \ude00 an emoji, and a whole \u{1F600}' }] }],
  ])('holding half an emoji can be closed by a look, which shows it: %s', (_, report) => {
    const { w, id } = open(report);
    reviewed(w);
    refuses(w, 'an emoji');
    const brief = close(w, id);
    expect(brief).toContain('half \\ud83d and \\ude00 an emoji, and a whole \u{1F600}');
    lands(w);
  });

  test('that arrives with others at once is kept with each of them', async () => {
    const { w, id, briefs, numbers } = open(() => 'All good.');
    const path = join(temp(), 'agent.jsonl');
    writeFileSync(path, JSON.stringify({ type: 'user', message: { role: 'user', content: briefs[0] } }) + '\n');
    const send = (i) => new Promise((done) => {
      const child = spawn('node', [MAIN, 'hook', 'agent-finished'], { env: w.env });
      child.on('close', done);
      child.stdin.end(JSON.stringify({ hook_event_name: 'SubagentStop', cwd: w.repo, agent_id: 'first', agent_type: 'reviewer', agent_transcript_path: path, last_assistant_message: `Part ${i} blocks landing.` }));
    });
    const parts = [0, 1, 2, 3, 4, 5, 6, 7];
    expect(await Promise.all(parts.map(send))).toEqual(parts.map(() => 0));
    reviewed(w);
    const refused = refuses(w, parts.map((i) => `Part ${i} blocks landing.`));
    expect(new Set(refused.match(item(numbers[0]))).size).toBe(8);
    expect(rows(close(w, id))).toHaveLength(8);
    lands(w);
  });

  test('is held in a second worktree, where a look can close it', () => {
    // Very long, so the item names the file: the words have to be the same from both.
    const { w, id } = open(() => `${'x'.repeat(5000)} blocks`);
    const tree = { ...w, repo: join(temp(), 'tree') };
    git(w.repo, 'worktree', 'add', '-q', '--detach', tree.repo);
    reviewed(tree);
    refuses(tree, 'says something blocks. It is too long to show here');
    close(tree, id);
    lands(w);
  });

  test.each([['cut off', '{"number": "cb'], ['without a report', '{}']])('a saved one that is %s only holds its own change, and names the file', (_, damage) => {
    const { w, briefs, numbers } = open(() => 'All good.');
    const file = join(w.repo, '.git', 'clud-bug', `${numbers[0]}.refused.json`);
    writeFileSync(file, damage);
    reviewed(w);
    refuses(w, ['blocking finding still open: ?', file, 'delete it']);
    // The next answer for that number is saved beside it, and the damaged file is left as it is.
    answer(w, briefs[0], whole({ severity: 'high' }), 'first');
    refuses(w, ['wrong total', file]);
    expect(readFileSync(file, 'utf8')).toBe(damage);
    // Another change is not held by it.
    git(w.repo, 'checkout', '-qB', 'feat', 'origin/dev');
    commit(w.repo, { 'z.txt': 'z\n' });
    git(w.repo, 'push', '-qf', 'origin', 'HEAD:feat');
    reviewed(w);
    lands(w);
  });

  test.each([
    ['nothing readable', () => 'All good.'],
    ['a huge part in braces', () => `{${'a'.repeat(20_000_000)}}`],
    ['only findings that do not block', whole({ findings: [nit], severity: 'low' })],
  ])('is not made of an answer with %s, which a fresh review replaces', (_, report) => {
    const { w } = open(report);
    refuses(w, 'has no answer that counts');
    reviewed(w);
    lands(w);
  });
});

describe('a second look that was not reviewed', () => {
  test.each([['never answered', null], ['had a gap', { not_checked: ['b.txt'], earlier: [{ n: 1, status: 'fixed' }] }]])('can be asked for again: it %s', (_, more) => {
    const w = world();
    change(w);
    const { id } = reviewed(w, ['HEAD'], [{ findings: [bug] }]);
    change(w, { 'b.txt': 'fixed\n' });
    const first = review(w, 'HEAD', '--after', id);
    if (more) answer(w, first.briefs[0], more);
    reviewed(w, ['HEAD', '--after', id], [{ earlier: [{ n: 1, status: 'fixed' }] }]);
    lands(w);
  });
});

/** Runs each command `land` printed after "Next:", as printed, or with the commit `now` where it says to name the new one. */
function runPrinted(w, stderr, now) {
  const bin = temp();
  writeFileSync(join(bin, 'clud-bug'), `#!/bin/sh\nexec '${process.execPath}' '${MAIN}' "$@"\n`);
  chmodSync(join(bin, 'clud-bug'), 0o755);
  const commands = [...new Set([...stderr.matchAll(/^ *Next: (.+)$/gm)].map((m) => m[1]))]
    .map((c) => (now ? c.replace(/^clud-bug review \w+/, `clud-bug review ${now}`) : c));
  expect(commands.length, stderr).toBeGreaterThan(0);
  return commands.map((command) => {
    const r = spawnSync('/bin/sh', ['-c', command], { cwd: w.repo, encoding: 'utf8', env: { ...w.env, PATH: `${bin}:${w.env.PATH}` } });
    expect(r.status, `${command}\n${r.stderr}`).toBe(0);
    return r.stdout;
  });
}

test('a commit that changes no files after a clean review gets the look land names', () => {
  const w = world();
  change(w);
  const { id } = reviewed(w);
  const head = change(w, {});
  const [out] = runPrinted(w, refuses(w, `Next: clud-bug review ${head} --after ${id}`));
  answer(w, out.slice(out.indexOf('[clud-bug review ')).trim());
  expect(run(w, 'review', head, '--after', id).status).toBe(1);
  lands(w);
});

describe('every command land prints runs as printed', () => {
  const keeps = { base: { 'docs/decisions-branches/dev.md': 'x\n' } };
  const ready = () => {
    const w = world();
    change(w);
    return w;
  };
  test.each([
    ['a finding, once fixed', () => {
      const w = ready();
      reviewed(w, ['HEAD'], [{ findings: [bug] }]);
      return [w, () => change(w, { 'b.txt': 'fixed\n' })];
    }],
    ['a missing reason, once written', () => {
      const w = world(keeps);
      change(w, { 'b.js': 'x\n'.repeat(20) });
      reviewed(w, ['HEAD'], [{ reason: { status: 'missing' } }]);
      return [w, () => change(w, { 'docs/decisions-branches/feat.md': 'why\n' })];
    }],
    ['a reviewer of a second look with no answer', () => {
      const w = ready();
      const { id } = reviewed(w, ['HEAD'], [{ findings: [nit] }]);
      change(w, { 'b.txt': 'more\n' });
      review(w, 'HEAD', '--after', id);
      return [w];
    }],
    ['a second look with 1 reviewer that now needs 2', () => {
      const w = ready();
      const { id } = reviewed(w);
      change(w, { 'b.txt': 'more\n' });
      reviewed(w, ['HEAD', '--after', id]);
      moveDev(w, { [SETTINGS]: JSON.stringify({ lands: 'dev', since: w.since, risky: { '*.txt': "money, $HOME and 'quotes'" } }) });
      return [w];
    }],
    ['a commit with no review', () => {
      const w = ready();
      reviewed(w);
      change(w, { 'c.txt': 'x\n' });
      return [w];
    }],
    ['a running check and a closed pull request', () => {
      const w = ready();
      reviewed(w);
      pr(w, { checks: [{ name: 'ci', workflowName: 'w', status: 'IN_PROGRESS', conclusion: '' }] });
      return [w];
    }],
    ['a closed pull request', () => {
      const w = ready();
      reviewed(w);
      pr(w, { state: 'CLOSED' });
      return [w];
    }],
    ['the wrong base', () => {
      const w = ready();
      reviewed(w);
      pr(w, { base: 'main' });
      return [w];
    }],
  ])('%s', (_, setUp) => {
    const [w, first] = setUp();
    const r = run(w, 'land', '1');
    expect(r.status, r.stdout).toBe(1);
    runPrinted(w, r.stderr, first?.());
  });
});

describe("GitHub's checks, by event", () => {
  const ran = (event, conclusion, startedAt, status = 'COMPLETED') => ({ name: 'ci', workflowName: 'w', event, status, conclusion, startedAt });
  const open = (more) => {
    const w = world();
    change(w);
    reviewed(w);
    pr(w, more);
    return w;
  };

  test('a pull_request run that failed is not hidden by a later push run that passed', () => {
    refuses(open({ checks: [ran('pull_request', 'FAILURE', '1'), ran('push', 'SUCCESS', '2')] }), 'GitHub check "w / ci" failed');
  });

  test('a run still going is not hidden by a later one that passed', () => {
    refuses(open({ checks: [ran('push', '', '1', 'IN_PROGRESS'), ran('push', 'SUCCESS', '2')] }), 'hasn\'t finished');
  });

  test('checks that show up on the second look count', () => {
    refuses(open({ later: [ran('push', 'FAILURE', '1')] }), 'GitHub check "w / ci" failed');
  });
});

describe('the settings file', () => {
  const file = (w, more) => JSON.stringify({ lands: 'dev', since: w.since, ...more });
  const push = (w, branch, body) => {
    git(w.repo, 'checkout', '-qb', `tmp-${branch}`, 'origin/dev');
    commit(w.repo, { [SETTINGS]: body });
    git(w.repo, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    git(w.repo, 'checkout', '-q', 'feat');
  };

  test('a pull request into dev is refused when another branch names itself', () => {
    const w = world();
    change(w);
    reviewed(w);
    push(w, 'join', file(w, { lands: 'join' }));
    refuses(w, ['join is the landing branch', 'Next: gh pr edit 1 --base join']);
  });

  test.each([
    ['not valid', () => '{ nope', 'is not a JSON object'],
    ['a bad "risky"', (w) => file(w, { risky: ['a'] }), '"risky"'],
    ['another landing branch', (w) => file(w, { lands: 'join' }), 'it would name join'],
  ])('is refused when the change makes it %s', (_, body, what) => {
    const w = world();
    change(w, { [SETTINGS]: body(w) });
    reviewed(w);
    refuses(w, ['the change to .claude/skills/.clud-bug.json', what]);
  });

  test.each([
    ['not valid', () => '{ nope'],
    ['a bad "risky"', (w) => file(w, { risky: ['a'] })],
  ])('that is broken on dev can be repaired through land: %s', (_, body) => {
    const w = world();
    moveDev(w, { [SETTINGS]: body(w) });
    git(w.repo, 'fetch', '-q');
    git(w.repo, 'merge', '-q', '--no-edit', 'origin/dev');
    change(w, { [SETTINGS]: file(w) });
    const { briefs } = reviewed(w);
    expect(briefs).toHaveLength(2);
    expect(lands(w)).toContain('This change repairs it, so it is judged by the settings in the change.');
  });
});

describe('a broken settings file on dev', () => {
  test('is not repaired by an old good copy the change never touched', () => {
    const w = world();
    change(w);
    moveDev(w, { [SETTINGS]: '{ nope' });
    git(w.repo, 'fetch', '-q');
    const r = run(w, 'review', 'HEAD');
    expect(r.status, r.stdout).toBe(1);
    expect(r.stderr).toContain("can't read .claude/skills/.clud-bug.json on dev");
  });
});

describe('the reason', () => {
  test('is asked for from the same start that land uses', () => {
    const w = world({ base: { 'docs/decisions-branches/dev.md': 'x\n' } });
    change(w);
    const { id } = reviewed(w);
    moveDev(w, { 'docs/decisions-branches/other.md': 'x\n' });
    git(w.repo, 'fetch', '-q');
    git(w.repo, 'merge', '-q', '--no-edit', 'origin/dev');
    change(w, { 'b.js': 'x\n'.repeat(20) });
    expect(review(w, 'HEAD', '--after', id).briefs[0]).toContain('say why');
  });
});

describe('the command to run again', () => {
  test('keeps --merge, --subject, and --body-file', () => {
    const w = world();
    change(w);
    reviewed(w);
    write(w.repo, { '.git/refs/notes/clud-bug.lock': '' });
    const body = join(temp(), "the body's.txt");
    writeFileSync(body, 'why');
    const r = run(w, 'land', '1', '--merge', '--subject', 'Add b', '--body-file', body);
    expect(r.stderr).toContain(`Run: clud-bug land 1 --merge --subject 'Add b' --body-file '${body.replace(/'/g, "'\\''")}'`);
  });
});

describe('init and "risky"', () => {
  const read = (w) => JSON.parse(readFileSync(join(w.repo, SETTINGS), 'utf8'));

  test('keeps it from the landing branch when the file here has none', () => {
    const w = world({ settings: null });
    moveDev(w, { [SETTINGS]: JSON.stringify({ risky: { 'db/**': 'data' } }) });
    write(w.repo, { [SETTINGS]: JSON.stringify({ strict: true }) });
    const r = run(w, 'init');
    expect(read(w).risky).toEqual({ 'db/**': 'data' });
    expect(r.stdout).not.toContain('differs');
  });

  test('keeps both and says so when the 2 differ', () => {
    const w = world({ settings: null });
    moveDev(w, { [SETTINGS]: JSON.stringify({ risky: { 'db/**': 'data' } }) });
    write(w.repo, { [SETTINGS]: JSON.stringify({ risky: { 'pay/**': 'money' } }) });
    const r = run(w, 'init');
    expect(read(w).risky).toEqual({ 'db/**': 'data', 'pay/**': 'money' });
    expect(r.stdout).toContain('"risky" differs between the file here and the one on dev; kept both');
  });
});

describe('a merge of the landing branch that drops what landed there', () => {
  const beside = (brief) => /These files also changed on dev[^\n]*\n([\s\S]*?)\nDiff against dev: (.*)/.exec(brief);
  /** A reviewed change to price.txt, and then a landed change to the same line, a new file, and `more`. */
  function moved(more = {}, settings = {}) {
    const w = world({ base: { 'price.txt': 'price 10\n' }, settings });
    change(w, { 'price.txt': 'price 10 USD\n', 'feature.txt': 'f\n' });
    const { id } = reviewed(w);
    moveDev(w, { 'price.txt': 'price 99\n', 'security.txt': 'login check\n', ...more });
    git(w.repo, 'fetch', '-q');
    return { w, id };
  }
  /** Merges dev with our side of everything, bar the files in `theirs`. */
  function keepOurs(w, ...theirs) {
    git(w.repo, 'merge', '-q', '-s', 'ours', '-m', 'Merge dev', 'origin/dev');
    if (theirs.length) git(w.repo, 'checkout', 'origin/dev', '--', ...theirs);
    git(w.repo, 'commit', '-qa', '--amend', '--no-edit');
    git(w.repo, 'push', '-q', 'origin', 'HEAD:feat');
    return git(w.repo, 'rev-parse', 'HEAD');
  }
  /** Runs the look `land` names, and returns its brief. */
  function look(w, ...expected) {
    const [out] = runPrinted(w, refuses(w, 'has no review', ...expected));
    return out.slice(out.indexOf('[clud-bug review ')).trim();
  }

  test("shows each such file, against dev, in the look land asks for", () => {
    const { w } = moved();
    keepOurs(w);
    const brief = look(w);
    const [, files, command] = beside(brief);
    expect(files.split('\n')).toEqual(['- price.txt', '- security.txt']);
    expect(brief).not.toContain('No file changed');
    const shown = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8' }).stdout;
    expect(shown).toContain('-price 99\n+price 10 USD');
    expect(shown).toContain('-login check');
    expect(shown).not.toContain('feature.txt');
    // A reviewer that says so holds the landing, so what landed is still there.
    answer(w, brief, { findings: [{ ...bug, breaks: 'puts the old price back' }] });
    refuses(w, 'puts the old price back');
    expect(git(w.origin, 'show', 'dev:price.txt')).toBe('price 99');
  });

  test('lists only the file still different, also when it changed since the last look', () => {
    const { w } = moved();
    keepOurs(w, 'security.txt');
    expect(beside(look(w))[1]).toBe('- price.txt');
    change(w, { 'price.txt': 'price 11\n' });
    const brief = look(w);
    expect(brief).toContain('Files:\n- price.txt\n- security.txt\n');
    expect(beside(brief)[1]).toBe('- price.txt');
  });

  test('lists it in a later look too, when the drop came after a merge git made by itself', () => {
    const w = world();
    change(w);
    reviewed(w);
    moveDev(w, { 'security.txt': 'login check\n' });
    git(w.repo, 'fetch', '-q');
    git(w.repo, 'merge', '-q', '--no-edit', 'origin/dev');
    git(w.repo, 'rm', '-q', 'security.txt');
    change(w, {});
    const brief = look(w);
    // Gone before and gone now: no file changed since the last look.
    expect(brief).toContain('Files:\n\n');
    expect(beside(brief)[1]).toBe('- security.txt');
  });

  test('takes a second reviewer for a named risk on such a file', () => {
    const { w } = moved({ 'db/1.sql': 'x\n' }, { risky: { 'db/**': 'saved data' } });
    keepOurs(w, 'price.txt', 'security.txt');
    const [out] = runPrinted(w, refuses(w, 'has no review'));
    expect(out).toContain('brief 2 of 2, for Wasp');
    expect(out).toContain('only this risk: saved data.');
  });

  test('refuses a look whose brief did not list them', () => {
    const { w, id } = moved();
    keepOurs(w);
    const { briefs, numbers } = review(w, 'HEAD', '--after', id);
    answer(w, briefs[0]);
    const path = join(w.repo, '.git', 'clud-bug', `${numbers[0]}.brief.json`);
    const { landed, ...rest } = JSON.parse(readFileSync(path, 'utf8'));
    expect(landed).toEqual(['price.txt', 'security.txt']);
    writeFileSync(path, JSON.stringify(rest));
    refuses(w, "covered don't match the change now");
  });

  test('stays reviewed when dev moves on, and is in the note', () => {
    const { w } = moved();
    const head = keepOurs(w);
    answer(w, look(w));
    moveDev(w, { 'z.txt': 'z\n' });
    lands(w);
    expect(note(w, head).landed).toEqual(['price.txt', 'security.txt']);
  });

  test('is shown in a first review too, where the change and dev merged each other', () => {
    const w = world();
    const first = change(w);
    git(w.repo, 'push', '-q', 'origin', `${first}:refs/heads/side`);
    moveDev(w, { 'security.txt': 'login check\n' });
    // dev takes the first commit in a merge of its own, while feat merges dev and drops the file.
    const old = git(w.origin, 'rev-parse', 'dev');
    git(w.repo, 'fetch', '-q');
    git(w.repo, 'checkout', '-q', '--detach', 'origin/dev');
    git(w.repo, 'merge', '-q', '--no-ff', '-m', 'Land side', first);
    git(w.repo, 'push', '-q', 'origin', 'HEAD:dev');
    git(w.repo, 'checkout', '-q', 'feat');
    git(w.repo, 'merge', '-q', '-s', 'ours', '-m', 'Merge dev', old);
    change(w, { 'c.txt': 'x\n' });
    expect(review(w, 'HEAD').briefs[0]).toMatch(/- security\.txt/);
  });

  // Which of the 2 merge bases git names first goes by their times.
  test.each(['dev', 'the change'])('is reviewed, and never lands as a change to no files, where both merged each other and %s is the older', async (older) => {
    const w = world();
    const steps = [() => moveDev(w, { 'security.txt': 'login check\n' }), () => change(w)];
    if (older !== 'dev') steps.reverse();
    steps[0]();
    await new Promise((r) => setTimeout(r, 1100));
    steps[1]();
    const landed = devTip(w);
    reviewed(w);
    lands(w, '1', '--merge');
    git(w.repo, 'fetch', '-q');
    git(w.repo, 'merge', '-q', '-s', 'ours', '-m', 'Merge dev', landed);
    git(w.repo, 'push', '-q', 'origin', 'HEAD:feat');
    pr(w, { state: 'OPEN', merged: undefined, oid: undefined });
    setGh(w, (s) => (s.calls = []));
    const brief = look(w);
    expect(brief).toContain('- security.txt');
    answer(w, brief, { findings: [{ ...bug, breaks: 'drops the login check' }] });
    refuses(w, 'drops the login check');
  });

  test('lists everything on a line of the landing branch that shares no commit with the change', () => {
    const w = world();
    change(w);
    // Both take in the same work, which started from nothing.
    git(w.repo, 'checkout', '-q', '--orphan', 'import');
    git(w.repo, 'rm', '-rqf', '.');
    const other = commit(w.repo, { 'import.txt': 'i\n' });
    const join_ = (onto, how) => {
      git(w.repo, 'checkout', '-q', '--detach', onto);
      git(w.repo, 'merge', '-q', '--allow-unrelated-histories', '-s', how, '-m', 'Take in the import', other);
    };
    join_('origin/dev', 'ort');
    git(w.repo, 'push', '-q', 'origin', 'HEAD:dev');
    join_('feat', 'ours');
    git(w.repo, 'push', '-q', 'origin', 'HEAD:feat');
    const brief = look(w);
    expect(brief).toContain('- b.txt');
    expect(beside(brief)[1]).toBe('- import.txt');
    reviewed(w);
    lands(w);
  });
});

describe('an old copy of the landing branch', () => {
  /** A review, and then a merge of a dev whose newest commit, held in `there`, this clone's own copy lacks. */
  function behind() {
    const w = world();
    change(w);
    const first = reviewed(w);
    const old = git(w.repo, 'rev-parse', 'origin/dev');
    const there = moveDev(w, { 'security.txt': 'login check\n' });
    git(w.repo, 'fetch', '-q', w.origin, 'dev');
    git(w.repo, 'merge', '-q', '-s', 'ours', '-m', 'Merge dev', there);
    git(w.repo, 'push', '-q', 'origin', 'HEAD:feat');
    git(w.repo, 'update-ref', 'refs/remotes/origin/dev', old);
    return { w, first };
  }

  test('is brought up to date by review, so that land agrees', () => {
    const { w, first } = behind();
    const { briefs } = reviewed(w, ['HEAD', '--after', first.id]);
    expect(briefs[0]).toContain('These files also changed on dev');
    lands(w);
  });

  test('is said to be one where it cannot be, and the look is taken again', () => {
    const { w, first } = behind();
    git(w.repo, 'remote', 'set-url', 'origin', join(w.root, 'nowhere'));
    const r = run(w, 'review', 'HEAD', '--after', first.id);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain("clud-bug: can't fetch, so this goes by the copy of origin here (");
    answer(w, r.stdout.slice(r.stdout.indexOf('[clud-bug review ')).trim());
    git(w.repo, 'remote', 'set-url', 'origin', w.origin);
    // Its list lacks what landed. The first review still stands, so 1 look after it is enough.
    const [out] = runPrinted(w, refuses(w, ["covered don't match the change now.", `Next: clud-bug review ${tip(w)} --after ${first.id}`]));
    answer(w, out.slice(out.indexOf('[clud-bug review ')).trim());
    lands(w);
  });
});

describe('the fetch', () => {
  /** A clone whose settings also fetch, and prune, tags, notes, and its own branches. */
  function greedy(settings) {
    const w = world({ settings });
    commit(w.repo, { 'mine.txt': 'only copy\n' }, 'my work');
    git(w.repo, 'branch', 'unpushed');
    git(w.repo, 'tag', 'backup');
    git(w.repo, 'notes', 'add', '-m', 'my own note');
    git(w.repo, 'push', '-q', 'origin', 'origin/dev:refs/heads/gone');
    git(w.repo, 'fetch', '-q');
    git(w.origin, 'branch', '-qD', 'gone');
    git(w.origin, 'tag', 'theirs', 'dev');
    git(w.repo, 'checkout', '-q', '--detach');
    for (const kind of ['tags', 'notes', 'heads']) git(w.repo, 'config', '--add', 'remote.origin.fetch', `+refs/${kind}/*:refs/${kind}/*`);
    for (const key of ['fetch.pruneTags', 'fetch.prune', 'remote.origin.pruneTags']) git(w.repo, 'config', key, 'true');
    git(w.repo, 'config', 'remote.origin.tagOpt', '--tags');
    git(w.repo, 'push', '-q', 'origin', 'unpushed:feat');
    moveDev(w, { 'x.txt': 'x\n' });
    return w;
  }
  const refs = (w) => git(w.repo, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n');

  test.each([['check', {}], ['land 1', {}], ['init', null]])("%s changes only origin's copies of branches", (command, settings) => {
    const w = greedy(settings);
    const before = refs(w);
    const r = run(w, ...command.split(' '));
    expect(r.stderr).not.toContain('git fetch');
    const after = refs(w);
    const ours = (list) => list.filter((r) => !r.startsWith('refs/remotes/origin/'));
    expect(ours(after)).toEqual(ours(before));
    expect(after.join('\n')).toContain(`refs/remotes/origin/dev ${devTip(w)}`);
    expect(after.join('\n')).not.toContain('origin/gone');
  });

  test('drops the copy of a branch deleted on GitHub, which named itself the landing branch', () => {
    const w = world();
    git(w.repo, 'checkout', '-qb', 'join', 'origin/dev');
    commit(w.repo, { [SETTINGS]: JSON.stringify({ lands: 'join', since: w.since }) });
    git(w.repo, 'push', '-q', 'origin', 'join');
    git(w.repo, 'checkout', '-q', 'feat');
    git(w.repo, 'branch', '-qD', 'join');
    git(w.origin, 'branch', '-qD', 'join');
    expect(run(w, 'check').stdout).not.toContain('On join');
    change(w);
    reviewed(w);
    lands(w);
  });

  test('land leaves them alone when it merges, a pull request from a fork included', () => {
    const w = greedy({});
    git(w.repo, 'checkout', '-qB', 'feat', 'origin/dev');
    const head = commit(w.repo, { 'b.txt': 'two\n' });
    git(w.repo, 'push', '-q', 'origin', `${head}:refs/pull/1/head`);
    git(w.origin, 'branch', '-qD', 'feat');
    pr(w, { oid: head });
    const other = { ...w, repo: join(w.root, 'other') };
    git(w.root, 'clone', '-q', w.origin, other.repo);
    git(other.repo, 'config', '--add', 'remote.origin.fetch', '+refs/tags/*:refs/tags/*');
    git(other.repo, 'tag', 'backup');
    expect(run(other, 'land', '1').stderr).toContain(`commit ${head.slice(0, 10)} has no review`);
    git(other.repo, 'checkout', '-q', '--detach', head);
    reviewed(other);
    lands(other);
    expect(note(other, devTip(w)).commit).toBe(head);
    expect(git(other.repo, 'tag')).toBe('backup\ntheirs');
  });
});

describe('a clone with only 1 branch', () => {
  /** What `git clone --single-branch` of the default branch makes, sitting on the work. */
  function single(settings) {
    const w = world({ settings });
    const one = { ...w, repo: join(w.root, 'one') };
    git(w.root, 'clone', '-q', '--single-branch', w.origin, one.repo);
    return one;
  }

  test('check and init know dev', () => {
    expect(run(single({}), 'check').stdout).toContain('On dev, with no record:');
    const off = single(null);
    const r = run(off, 'init');
    expect(r.stdout, r.stderr).toContain('land it on dev.');
  });

  test('land lands into dev', () => {
    const w = single({});
    const other = { ...w, repo: join(w.root, 'clone') };
    const head = change(other);
    refuses(w, `commit ${head.slice(0, 10)} has no review`);
    git(w.repo, 'checkout', '-q', '--detach', head);
    reviewed(w);
    lands(w);
    expect(note(w, head).commit).toBe(head);
  });
});

describe('a reviewed commit that was never pushed', () => {
  const says = (commit, id) => [`commit ${commit.slice(0, 10)}, which builds on this one, was reviewed as ${id} but isn't on GitHub.`, `Next: git push origin '${commit}:refs/heads/feat'`];

  test('is what land says to push, and then it lands', () => {
    const w = world();
    change(w);
    const { id } = reviewed(w, ['HEAD'], [{ findings: [bug] }]);
    const fix = commit(w.repo, { 'b.txt': 'fixed\n' });
    const look = reviewed(w, ['HEAD', '--after', id], [{ earlier: [{ n: 1, status: 'fixed' }] }]);
    const refused = refuses(w, says(fix, look.id));
    // First, with what the commit on GitHub lacks after it.
    expect(refused.indexOf(fix.slice(0, 10))).toBeLessThan(refused.indexOf('blocking finding still open: b.txt:1 wrong total.'));
    runPrinted(w, /^ *Next: git push .*/m.exec(refused)[0]);
    lands(w);
    expect(git(w.origin, 'show', 'dev:b.txt')).toBe('fixed');
  });

  test('is named when nothing on GitHub was reviewed, and beside a check that failed', () => {
    const w = world();
    change(w);
    commit(w.repo, { 'c.txt': 'x\n' });
    const top = commit(w.repo, { 'd.txt': 'x\n' });
    const { id } = reviewed(w);
    refuses(w, [...says(top, id), `commit ${tip(w).slice(0, 10)} has no review.`, `Next: clud-bug review ${tip(w)}`]);
    pr(w, { checks: [{ context: 'lint', state: 'ERROR' }] });
    refuses(w, [...says(top, id), 'GitHub check "lint" failed']);
    // Also when the commit on GitHub was reviewed, and only the check stands in the way.
    git(w.repo, 'push', '-q', 'origin', 'HEAD:feat');
    const mend = commit(w.repo, { 'e.txt': 'x\n' });
    const next = reviewed(w);
    refuses(w, [...says(mend, next.id), 'GitHub check "lint" failed']);
  });

  test('is not made of a brief nobody answered, or of a commit that is on GitHub', () => {
    const w = world();
    const head = change(w);
    commit(w.repo, { 'c.txt': 'x\n' });
    review(w, 'HEAD');
    refuses(w, `Next: clud-bug review ${head}`);
    reviewed(w);
    git(w.repo, 'push', '-q', 'origin', 'HEAD:stacked');
    refuses(w, `Next: clud-bug review ${head}`);
  });

  test('is named after a merge that left it behind', () => {
    const w = world();
    change(w);
    reviewed(w);
    const more = commit(w.repo, { 'c.txt': 'x\n' });
    const { id } = reviewed(w);
    expect(lands(w)).toContain(`Left out of this merge: ${says(more, id)[0]}`);
  });

  test('is not to be pushed while a blocking finding is open there, and nothing else is hidden', () => {
    const w = world();
    change(w);
    const first = reviewed(w, ['HEAD'], [{ findings: [bug] }]);
    git(w.repo, 'checkout', '-qb', 'other-work');
    const more = commit(w.repo, { 'c.txt': 'c\n' });
    const { id } = reviewed(w, ['HEAD'], [{ findings: [{ ...bug, breaks: 'leaks a secret' }] }]);
    const refused = refuses(w, [`was reviewed as ${id} but isn't on GitHub, and a blocking finding is still open there: b.txt:1 leaks a secret; b.txt:1 wrong total.`,
      'fix that before you push it', `Next: clud-bug review ${more} --after ${id}`,
      '- blocking finding still open: b.txt:1 wrong total.', `Next: clud-bug review ${tip(w)} --after ${first.id}`]);
    expect(refused).not.toContain('git push');
    expect(refused).not.toContain('HEAD');
    runPrinted(w, refused);
  });

  test('is said to have a blocking finding when a merge leaves it behind', () => {
    const w = world();
    change(w);
    reviewed(w);
    commit(w.repo, { 'c.txt': 'x\n' });
    reviewed(w, ['HEAD'], [{ findings: [{ ...bug, breaks: 'the landed part leaks a secret' }] }]);
    expect(lands(w)).toMatch(/Left out of this merge: .* isn't on GitHub, and a blocking finding is still open there: b\.txt:1 the landed part leaks a secret\./);
  });
});

describe('records', () => {
  test('are found with 1 look at git, however many there are', () => {
    const real = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    const w = world();
    change(w);
    const { id, numbers } = reviewed(w);
    const log = join(w.root, 'git.log');
    writeFileSync(join(w.root, 'bin', 'git'), `#!/bin/sh\necho "$@" >> '${log}'\nexec '${real}' "$@"\n`);
    chmodSync(join(w.root, 'bin', 'git'), 0o755);
    const count = () => {
      rmSync(log, { force: true });
      expect(run(w, 'review', 'HEAD', '--after', id).stderr).toContain('nothing to review');
      return readFileSync(log, 'utf8').split('\n').length;
    };
    const few = count();
    for (let i = 0; i < 5; i++) {
      for (const kind of ['brief', 'answer']) {
        const text = readFileSync(join(w.repo, '.git/clud-bug', `${numbers[0]}.${kind}.json`), 'utf8');
        write(w.repo, { [`.git/clud-bug/cb-00000${i}-1.${kind}.json`]: text.replaceAll(id, `cb-00000${i}`) });
      }
    }
    expect(count()).toBe(few);
  });

  test.each(['', '{"number": "cb', 'null', '{}', '{"answer": {}}'])('a damaged answer file holding %j is named, with what to do', (damage) => {
    const w = world();
    change(w);
    const { id, numbers } = reviewed(w);
    const file = join(w.repo, '.git', 'clud-bug', `${numbers[0]}.answer.json`);
    writeFileSync(file, damage);
    for (const args of [['land', '1'], ['review', 'HEAD', '--after', id]]) {
      const r = run(w, ...args);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`clud-bug: ${file} is damaged`);
      expect(r.stderr).toContain('then delete it and ask for a new review: clud-bug review <commit>');
    }
    expect(merges(w)).toEqual([]);
  });

  test('a reviewer that did answer, with no hook to save it, is told where the hooks are', () => {
    const w = world();
    change(w);
    review(w, 'HEAD');
    refuses(w, "(no answer yet; if it did answer, the hooks aren't set up (clud-bug lock): https://github.com/thrillmade/clud-bug/blob/main/docs/review-record.md#hooks)");
  });
});

describe('a second, readable answer that says something blocks', () => {
  const late = { ...bug, breaks: 'loses the order' };

  test('holds the landing until a look closes it', () => {
    const w = world();
    change(w);
    const { briefs, id, numbers } = reviewed(w);
    answer(w, briefs[0], { findings: [late] });
    const refused = refuses(w, [`refused answer ${numbers[0]} `, 'loses the order', `Next: clud-bug review ${tip(w)} --after ${id}`]);
    const [out] = runPrinted(w, refused);
    answer(w, out.slice(out.indexOf('[clud-bug review ')).trim(), { earlier: [{ n: 1, status: 'not real', why: 'looked' }] });
    // The first answer still stands.
    expect(JSON.parse(readFileSync(join(w.repo, '.git/clud-bug', `${numbers[0]}.answer.json`), 'utf8')).answer.findings).toEqual([]);
    lands(w);
  });

  test('changes nothing when it is the first one again, or blocks nothing', () => {
    const w = world();
    change(w);
    const { briefs } = reviewed(w, ['HEAD'], [{ findings: [bug] }]);
    const before = readdirSync(join(w.repo, '.git/clud-bug'));
    answer(w, briefs[0], { findings: [bug] });
    expect(readdirSync(join(w.repo, '.git/clud-bug'))).toEqual(before);
    answer(w, briefs[0], { findings: [nit] });
    expect(readdirSync(join(w.repo, '.git/clud-bug')).filter((f) => f.includes('refused'))).toEqual([]);
  });

  test('holds when the same text was refused before the first answer', () => {
    const w = world();
    change(w);
    const { id } = reviewed(w, ['HEAD'], [{ findings: [bug] }]);
    change(w, { 'b.txt': 'fixed\n' });
    const look = review(w, 'HEAD', '--after', id);
    const open = JSON.stringify({ review: look.numbers[0], not_checked: [], findings: [], earlier: [{ n: 1, status: 'still open', why: '' }] });
    const send = (report, ...before) => {
      const path = join(temp(), 'agent.jsonl');
      writeFileSync(path, [...before, { type: 'user', message: { content: look.briefs[0] } }].map((x) => JSON.stringify(x)).join('\n'));
      const event = { hook_event_name: 'SubagentStop', cwd: w.repo, agent_id: `a${before.length}`, agent_type: 'reviewer', agent_transcript_path: path, last_assistant_message: report };
      spawnSync('node', [MAIN, 'hook', 'agent-finished'], { input: JSON.stringify(event), encoding: 'utf8', env: w.env });
    };
    const text = `\`\`\`json\n${open}\n\`\`\``;
    // An agent already at work on something else doesn't count.
    send(text, { type: 'user', message: { content: 'look around' } }, { type: 'assistant', message: { content: 'ok' } });
    const saved = () => readdirSync(join(w.repo, '.git/clud-bug')).filter((f) => f.includes('refused'));
    const [kept] = saved();
    const was = readFileSync(join(w.repo, '.git/clud-bug', kept), 'utf8');
    answer(w, look.briefs[0], { earlier: [{ n: 1, status: 'fixed' }] });
    for (let i = 0; i < 2; i++) send(text);
    refuses(w, [`refused answer ${look.numbers[0]} `, `--after ${look.id}`]);
    expect(saved()).toHaveLength(2);
    expect(readFileSync(join(w.repo, '.git/clud-bug', kept), 'utf8')).toBe(was);
  });

  test.each([
    ['that is refused', () => 'This BLOCKS landing: loses the order.', 'loses the order'],
    ['that is readable', { findings: [late] }, 'loses the order'],
  ])('is kept beside a damaged one: a later one %s', (_, more, what) => {
    const w = world();
    change(w);
    const { briefs, numbers } = reviewed(w);
    const file = join(w.repo, '.git/clud-bug', `${numbers[0]}.answer.json`);
    writeFileSync(file, '{"number": "cb');
    answer(w, briefs[0], more);
    expect(readFileSync(file, 'utf8')).toBe('{"number": "cb');
    // As the message about the damaged file says to.
    rmSync(file);
    refuses(w, [`refused answer ${numbers[0]} `, what]);
  });

  test('holds when it takes back that a blocking finding was fixed', () => {
    const w = world();
    change(w);
    const { id } = reviewed(w, ['HEAD'], [{ findings: [bug] }]);
    change(w, { 'b.txt': 'fixed\n' });
    const look = reviewed(w, ['HEAD', '--after', id], [{ earlier: [{ n: 1, status: 'fixed' }] }]);
    answer(w, look.briefs[0], { earlier: [{ n: 1, status: 'still open' }] });
    refuses(w, [`refused answer ${look.numbers[0]} `, `--after ${look.id}`]);
  });
});

describe('init where there is no dev', () => {
  test('names a command that works, and --lands', () => {
    const w = world({ settings: null });
    git(w.repo, 'push', '-q', 'origin', '--delete', 'dev');
    git(w.repo, 'branch', '-qD', 'dev');
    commit(w.repo, { 'wip.txt': 'x\n' });
    git(w.repo, 'push', '-q', 'origin', 'HEAD:trunk');
    const { stderr } = run(w, 'init');
    expect(stderr).toContain('clud-bug init --lands <branch>');
    expect(stderr).not.toContain('HEAD');
    const [, command] = /Run: (git push .*?), or /.exec(stderr);
    expect(spawnSync('/bin/sh', ['-c', command], { cwd: w.repo, encoding: 'utf8' }).status, command).toBe(0);
    // The work here stays out of it.
    expect(devTip(w)).toBe(git(w.origin, 'rev-parse', 'main'));
    expect(run(w, 'init').status).toBe(0);
  });

  test('gives no command to push when origin names no default branch', () => {
    const w = world({ settings: null });
    git(w.repo, 'push', '-q', 'origin', '--delete', 'dev');
    git(w.origin, 'symbolic-ref', 'HEAD', 'refs/heads/gone');
    const { stderr, status } = run(w, 'init');
    expect(status).toBe(1);
    expect(stderr).toContain("Origin doesn't say which branch is its default, so make dev there yourself");
    expect(stderr).not.toContain('git push');
  });
});
