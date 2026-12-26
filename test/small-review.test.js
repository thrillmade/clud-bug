// `clud-bug review` and the agent-finished hook, run as commands on throwaway repositories.
// Needs `npm run build` first: this runs dist/main.js.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, test, vi } from 'vitest';
import { readReview } from '../dist/record.js';
import { diffArgs } from '../dist/repo.js';

// Each test starts many processes, and the machine may be busy.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const MAIN = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const SETTINGS = '.claude/skills/.clud-bug.json';
const made = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'small-')));
  made.push(d);
  return d;
};
// What the hook can't save is noted in the home folder, so the tests get one of their own.
process.env['HOME'] = temp();
function git(repo, ...args) {
  const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
}
function commit(repo, files, message = 'change') {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), body);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', message, '--allow-empty');
  return git(repo, 'rev-parse', 'HEAD');
}
const on = (more = {}) => JSON.stringify({ lands: 'dev', since: 'abc', ...more });
/** A repository on `feat`, branched from a `dev` holding `base`. */
function repoWith(base = { [SETTINGS]: on() }) {
  const repo = temp();
  git(repo, 'init', '-q', '-b', 'dev');
  const dev = commit(repo, { 'a.txt': 'one\n', ...base }, 'base');
  git(repo, 'checkout', '-qb', 'feat');
  return { repo, dev };
}

const run = (cwd, ...args) => spawnSync('node', [MAIN, ...args], { cwd, encoding: 'utf8' });
function review(cwd, ...args) {
  const r = run(cwd, 'review', ...args);
  expect(r.stderr, 'review failed').not.toMatch(/usage|fatal|Error/);
  expect(r.status, r.stderr).toBe(0);
  const briefs = r.stdout.trim().split(/^===== brief .*$/m).map((s) => s.trim()).filter(Boolean);
  return { briefs, numbers: briefs.map((b) => /^\[clud-bug review (\S+)\]/.exec(b)[1]), stderr: r.stderr };
}

const block = (answer) => `Looked.\n\n\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``;
const clean = (number, more = {}) => block({ review: number, not_checked: [], findings: [], ...more });
const bug = { file: 'a.txt', line: 1, breaks: 'wrong total', sure: 'certain', blocks: true };

// Transcript entries, shaped as Claude Code 2.1 writes them.
const said = (content) => ({ type: 'user', message: { role: 'user', content } });
const reminder = { type: 'user', isMeta: true, message: { role: 'user', content: '<system-reminder>hand back</system-reminder>' } };
const later = (content) => ({ type: 'user', isMeta: true, origin: { kind: 'coordinator' }, message: { role: 'user', content: `The coordinator sent a message while you were working:\n${content}` } });
const did = (...content) => ({ type: 'assistant', message: { role: 'assistant', model: 'model-x', content } });
const handback = (message) => did({ type: 'tool_use', name: 'SubagentHandback', input: { message } });

function event(cwd, entries, last, more = {}) {
  const path = join(temp(), 'agent.jsonl');
  writeFileSync(path, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return JSON.stringify({ hook_event_name: 'SubagentStop', cwd, agent_id: 'agent1', agent_type: 'reviewer', agent_transcript_path: path, last_assistant_message: last, ...more });
}
function hook(input, env = {}) {
  const r = spawnSync('node', [MAIN, 'hook', 'agent-finished'], { input, encoding: 'utf8', env: { ...process.env, ...env } });
  // Silent and 0, whatever it was given.
  expect([r.status, r.stdout, r.stderr]).toEqual([0, '', '']);
}
/** A new agent is sent `brief` and reports `report`. */
const finish = (cwd, brief, report, more) => hook(event(cwd, [said(brief), reminder, did()], report, more));

const folder = (repo) => join(repo, '.git', 'clud-bug');
const saved = (repo, name) => JSON.parse(readFileSync(join(folder(repo), name), 'utf8'));
const log = (repo) => (existsSync(join(folder(repo), 'problems.log')) ? readFileSync(join(folder(repo), 'problems.log'), 'utf8') : '');
const idOf = (number) => number.slice(0, -2);
const lines = (n) => 'x\n'.repeat(n);

describe('the brief', () => {
  test('names the review, the repository, the commit, the start, the diff, and the files', () => {
    const { repo, dev } = repoWith();
    const head = commit(repo, { 'b.txt': 'two\n' });
    git(repo, 'checkout', '-q', 'dev');
    commit(repo, { 'elsewhere.txt': 'moved on\n' });
    mkdirSync(join(repo, 'sub'));
    const { briefs, numbers } = review(join(repo, 'sub'), 'feat');
    expect(briefs).toHaveLength(1);
    expect(numbers[0]).toMatch(/^cb-[0-9a-f]{6}-1$/);
    expect(briefs[0].split('\n')[0]).toBe(`[clud-bug review ${numbers[0]}] repository: ${repo}`);
    expect(briefs[0]).toContain(`Commit: ${head}\nStart: ${dev} (merge base with dev)`);
    expect(briefs[0]).toContain(`Diff: git -C '${repo}' `);
    expect(briefs[0]).toContain(` ${dev} ${head}\nFiles:\n- b.txt\n`);
    expect(briefs[0]).toContain('Look for: anything that could break, whether the docs still match the code');
    expect(briefs[0]).toContain(`"review": "${numbers[0]}"`);
    expect(briefs[0]).not.toMatch(/"reason"|"earlier"|say why/);
    expect(saved(repo, `${numbers[0]}.brief.json`)).toMatchObject({ commit: head, start: dev, files: ['b.txt'], landed: [], text: briefs[0] });
  });

  test('is the same text to the letter, and the saved files hold the same fields', () => {
    const { repo, dev } = repoWith();
    const head = commit(repo, { 'b.txt': 'two\n' });
    const { briefs, numbers } = review(repo, head, '--second', 'money');
    const text = (number, lookFor) => [
      `[clud-bug review ${number}] repository: ${repo}`,
      '',
      `Commit: ${head}`,
      `Start: ${dev} (merge base with dev)`,
      `Diff: git -C '${repo}' ${diffArgs(dev, head).join(' ')}`,
      'Files:',
      '- b.txt',
      '',
      `Look for: ${lookFor}`,
      '',
      'End your report with 1 JSON block in this format, with nothing after it. An empty list means none. "not_checked" is for parts of the change you could not read or check, not tests to run elsewhere (say that in "sure").',
      '```json',
      '{',
      `  "review": "${number}",`,
      '  "not_checked": ["<a part of the change you could not read or check>"],',
      '  "findings": [{"file": "<path>", "line": <number or null>, "breaks": "<what breaks>", "sure": "<how sure>", "blocks": <true or false>}]',
      '}',
      '```',
    ].join('\n');
    expect(briefs).toEqual([
      text(numbers[0], 'anything that could break, whether the docs still match the code, and whether names, numbers, and claims in changed text are true.'),
      text(numbers[1], 'only this risk: money.'),
    ]);
    for (const [i, number] of numbers.entries()) {
      const stored = { number, commit: head, start: dev, files: ['b.txt'], landed: [], after: null, askReason: false, risks: ['money'], earlier: [], text: briefs[i] };
      expect(saved(repo, `${number}.brief.json`)).toStrictEqual(stored);
    }
    finish(repo, briefs[0], clean(numbers[0]));
    expect(saved(repo, `${numbers[0]}.answer.json`)).toStrictEqual({
      number: numbers[0], agent: 'agent1', role: 'reviewer', model: 'model-x', asked: briefs[0], report: clean(numbers[0]),
      answer: { not_checked: [], findings: [], reason: null, earlier: [] },
    });
    expect(readdirSync(folder(repo)).sort()).toEqual([`${numbers[0]}.answer.json`, `${numbers[0]}.brief.json`, `${numbers[1]}.brief.json`].sort());
  });

  test('says what "not_checked" is for', () => {
    const { repo } = repoWith();
    const { briefs } = review(repo, commit(repo, { 'b.txt': 'two\n' }));
    expect(briefs[0]).toContain('"not_checked" is for parts of the change you could not read or check, not tests to run elsewhere (say that in "sure").');
  });

  test('its own format example, sent back untouched, is not an answer', () => {
    const { repo } = repoWith();
    const { briefs, numbers } = review(repo, commit(repo, { 'b.txt': 'two\n' }));
    finish(repo, briefs[0], briefs[0]);
    expect(saved(repo, `${numbers[0]}.refused.json`).refused).toBe("the JSON block doesn't parse");
  });

  test('refuses an empty range and a name that is not a commit', () => {
    const { repo, dev } = repoWith();
    expect(run(repo, 'review', dev).stderr).toMatch(/nothing to review/);
    expect(run(repo, 'review', 'nope').status).toBe(1);
  });
});

describe('how many reviewers', () => {
  const risky = { [SETTINGS]: on({ risky: { 'db/**': 'saved data', '**/*.pay': 'money' } }) };

  test('a risky path takes 2, and the second looks only at that risk', () => {
    const { repo } = repoWith(risky);
    const { briefs, numbers } = review(repo, commit(repo, { 'db/x/1.sql': 'x\n', 'top.pay': 'x\n' }));
    expect(numbers[1]).toBe(`${idOf(numbers[0])}-2`);
    expect(briefs[0]).toContain('Look for: anything that could break');
    expect(briefs[1]).toContain('Look for: only this risk: saved data; money.');
  });

  test('a file moved out of a risky path still counts', () => {
    const { repo } = repoWith({ ...risky, 'db/old.sql': 'select 1;\n' });
    git(repo, 'mv', 'db/old.sql', 'old.sql');
    expect(review(repo, commit(repo, {})).briefs).toHaveLength(2);
  });

  test.each(['.github/workflows/ci.yml', '.claude/settings.json', 'scripts/check.sh', SETTINGS])('%s is a check', (path) => {
    const { repo } = repoWith();
    const { briefs } = review(repo, commit(repo, { [path]: '{}\n' }));
    expect(briefs[1]).toContain('only this risk: a change to the checks.');
  });

  test('a repository that is not switched on takes 2, with the usual risks', () => {
    for (const base of [{}, { [SETTINGS]: JSON.stringify({ lands: 'dev' }) }]) {
      const { repo } = repoWith(base);
      const { briefs } = review(repo, commit(repo, { 'b.txt': 'two\n' }));
      expect(briefs[1]).toContain('only this risk: money, sign-in, permissions, saved data, client files, a release, private material made public, and a change to the checks.');
    }
  });

  test('--second takes 2', () => {
    const { repo } = repoWith();
    const { briefs } = review(repo, commit(repo, { 'b.txt': 'two\n' }), '--second', 'sign-in');
    expect(briefs[1]).toContain('only this risk: sign-in.');
  });
});

describe('a missing reason', () => {
  const kept = { [SETTINGS]: on(), 'docs/decisions-branches/dev.md': 'x\n' };
  const asked = (base, files) => {
    const { repo } = repoWith(base);
    const { briefs } = review(repo, commit(repo, files), '--second', 'money');
    expect(briefs[1]).not.toContain('say why');
    return briefs[0].includes('does the change say why it was made?');
  };

  test('is asked of the first reviewer at 20 changed lines outside docs', () => {
    expect(asked(kept, { 'b.js': lines(20) })).toBe(true);
    expect(asked(kept, { 'b.js': lines(19), 'docs/x.txt': lines(30), 'README.md': lines(30) })).toBe(false);
    expect(asked(kept, { 'b.js': lines(20), 'docs/decisions-branches/feat.md': 'why\n' })).toBe(false);
    expect(asked({ [SETTINGS]: on() }, { 'b.js': lines(20) })).toBe(false);
  });

  test('has to be answered', () => {
    const { repo } = repoWith(kept);
    const head = commit(repo, { 'b.js': lines(20) });
    const answers = [
      [{}, /"reason" must say/],
      [{ reason: { status: 'not needed' } }, /has to say why/],
    ];
    for (const [more, why] of answers) {
      const { briefs, numbers } = review(repo, head);
      finish(repo, briefs[0], clean(numbers[0], more));
      expect(saved(repo, `${numbers[0]}.refused.json`).refused).toMatch(why);
    }
    const { briefs, numbers } = review(repo, head);
    finish(repo, briefs[0], clean(numbers[0], { reason: { status: 'missing' } }));
    expect(readReview(repo, numbers[0]).reason).toEqual({ status: 'missing', why: '' });
  });
});

describe('settings', () => {
  test('come from the landing branch, never from the change', () => {
    const { repo } = repoWith({ [SETTINGS]: on({ risky: { 'db/**': 'saved data' } }) });
    // The change drops its own risky paths and names its branch as the landing branch.
    const head = commit(repo, { [SETTINGS]: JSON.stringify({ lands: 'feat', since: 'abc' }), 'db/1.sql': 'x\n' });
    const { briefs } = review(repo, head);
    expect(briefs[0]).toContain('(merge base with dev)');
    expect(briefs[1]).toContain('saved data');
  });

  test('come from origin, and from the local branch only when it was never pushed', () => {
    const { repo, dev } = repoWith();
    const head = commit(repo, { 'db/1.sql': 'x\n' });
    git(repo, 'checkout', '-q', 'dev');
    commit(repo, { [SETTINGS]: on({ risky: { 'db/**': 'local only' } }) });
    git(repo, 'update-ref', 'refs/remotes/origin/dev', dev);
    const pushed = review(repo, head);
    expect(pushed.briefs).toHaveLength(1);
    expect(pushed.briefs[0]).toContain('(merge base with origin/dev)');
    git(repo, 'update-ref', '-d', 'refs/remotes/origin/dev');
    expect(review(repo, head).briefs[1]).toContain('local only');
  });

  test('follow a branch whose own settings name it', () => {
    const { repo } = repoWith({});
    git(repo, 'checkout', '-qb', 'join', 'dev');
    const tip = commit(repo, { [SETTINGS]: JSON.stringify({ lands: 'join', since: 'abc' }) });
    git(repo, 'checkout', '-qb', 'work');
    const { briefs } = review(repo, commit(repo, { 'b.txt': 'x\n' }));
    expect(briefs).toHaveLength(1);
    expect(briefs[0]).toContain(`Start: ${tip} (merge base with join)`);
  });

  test.each(['main', 'master'])('%s is refused as the landing branch', (name) => {
    const { repo } = repoWith({});
    git(repo, 'checkout', '-qb', name, 'dev');
    commit(repo, { [SETTINGS]: JSON.stringify({ lands: name }) });
    git(repo, 'checkout', '-q', 'feat');
    const r = run(repo, 'review', commit(repo, { 'b.txt': 'x\n' }));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/main and master are refused/);
  });

  test('2 branches that each name themselves, or settings that do not parse, stop the review', () => {
    const { repo } = repoWith();
    git(repo, 'checkout', '-qb', 'join', 'dev');
    commit(repo, { [SETTINGS]: JSON.stringify({ lands: 'join' }) });
    git(repo, 'checkout', '-q', 'feat');
    const head = commit(repo, { 'b.txt': 'x\n' });
    expect(run(repo, 'review', head).stderr).toMatch(/more than one branch/);

    const broken = repoWith({ [SETTINGS]: '{ nope' });
    expect(run(broken.repo, 'review', commit(broken.repo, { 'b.txt': 'x\n' })).stderr).toMatch(/not a JSON object/);
  });
});

/** A switched-on repository with one review asked for. */
function open(...args) {
  const { repo } = repoWith();
  const head = commit(repo, { 'b.txt': 'two\n' });
  const { briefs, numbers } = review(repo, head, ...args);
  return { repo, head, brief: briefs[0], number: numbers[0], briefs, numbers };
}

describe('saving an answer', () => {
  test('records the agent, its role and model, what it was asked, and works out the result', () => {
    const { repo, brief, number } = open();
    finish(repo, brief, clean(number, { findings: [bug] }));
    expect(readReview(repo, idOf(number))).toMatchObject({
      result: 'findings', findings: [bug],
      reviewers: [{ number, agent: 'agent1', role: 'reviewer', model: 'model-x', asked: brief, result: 'findings' }],
    });
  });

  test('clean, or not reviewed when a part was not checked or nothing came back', () => {
    const a = open();
    expect(readReview(a.repo, a.number)).toMatchObject({ result: 'not reviewed', reviewers: [{ refused: expect.stringMatching(/^no answer yet; /), model: null }] });
    finish(a.repo, a.brief, clean(a.number));
    expect(readReview(a.repo, a.number).result).toBe('clean');

    const b = open();
    finish(b.repo, b.brief, clean(b.number, { not_checked: ['the tests'] }));
    expect(readReview(b.repo, b.number).result).toBe('not reviewed');

    const c = open('--second', 'money');
    finish(c.repo, c.brief, clean(c.number, { findings: [bug] }));
    expect(readReview(c.repo, c.number).result).toBe('not reviewed');
    finish(c.repo, c.briefs[1], clean(c.numbers[1]), { agent_id: 'agent2' });
    expect(readReview(c.repo, c.number)).toMatchObject({ result: 'findings', reviewers: [{ agent: 'agent1' }, { agent: 'agent2' }] });
  });

  test('takes the handback over a shorter last message, and an unknown model is null', () => {
    const { repo, brief, number } = open();
    const entries = [said([{ type: 'text', text: brief }]), handback('old'), handback(clean(number))];
    delete entries[1].message.model;
    delete entries[2].message.model;
    hook(event(repo, entries, 'Done.'));
    expect(saved(repo, `${number}.answer.json`).model).toBeNull();
  });

  test('keeps what the chat added, before, after, or later', () => {
    const { repo, brief, number } = open();
    hook(event(repo, [said(`Please.\n\n${brief}\n\nAlso the tests.`), did(), later('And the docs.')], clean(number)));
    expect(saved(repo, `${number}.answer.json`).asked).toMatch(/^Please\.[\s\S]*Also the tests\.[\s\S]*And the docs\.$/);
  });

  test.each([
    ['a brief with a part cut out', (b) => [said(b.replace(/^Files:\n- .*$/m, ''))], /brief isn't there whole/],
    ['an agent already at work', (b) => [said('Build it.'), did(), later(b)], /already working on something else/],
    ['an agent with work before the brief', (b) => [did(), said(b)], /already working on something else/],
  ])('refuses %s', (_, entries, why) => {
    const { repo, brief, number } = open();
    hook(event(repo, entries(brief), clean(number)));
    expect(readReview(repo, number).result).toBe('not reviewed');
    expect(saved(repo, `${number}.refused.json`).refused).toMatch(why);
    expect(log(repo)).toMatch(why);
  });

  describe('a brief the harness indented, as for a workflow', () => {
    const indented = (brief) => brief.split('\n').map((l) => `  ${l}`).join('\n');
    const send = (change) => {
      const { repo, brief, number } = open();
      finish(repo, `[Workflow harness] The computed task text follows:\n${change(indented(brief))}`, clean(number));
      return { repo, number };
    };

    test('counts as whole', () => {
      const { repo, number } = send((text) => text);
      expect(readReview(repo, number).result).toBe('clean');
      // Blank lines may arrive without the indent.
      const bare = send((text) => text.replace(/^ +$/gm, ''));
      expect(readReview(bare.repo, bare.number).result).toBe('clean');
    });

    test.each([
      ['a line changed', (t) => t.replace('Look for: anything', 'Look for: nothing')],
      ['a line missing', (t) => t.replace(/^  Files:\n/m, '')],
      ['a line indented differently', (t) => t.replace('  Files:', ' Files:')],
    ])('does not with %s', (_, change) => {
      const { repo, number } = send(change);
      expect(saved(repo, `${number}.refused.json`).refused).toMatch(/isn't there whole/);
    });

    test('quoted in a reply or a tool\'s output is not a brief', () => {
      const { repo, brief } = open();
      hook(event(repo, [said('Look.'), did({ type: 'text', text: indented(brief) }), said([{ type: 'tool_result', content: indented(brief) }])], 'ok'));
      expect(log(repo)).toBe('');
      expect(readdirSync(folder(repo)).filter((f) => !f.endsWith('.brief.json'))).toEqual([]);
    });
  });

  test('leaves a line when the chat mentions a review it cannot use', () => {
    const { repo, brief, number } = open();
    finish(repo, `> ${brief}`, clean(number));
    expect(log(repo)).toContain(`${number} was mentioned to agent agent1, but not as a brief`);
    expect(existsSync(join(folder(repo), `${number}.answer.json`))).toBe(false);
  });

  test('leaves that line in the repository the message names, and for a mangled second brief', () => {
    const { repo, brief, number } = open();
    finish(temp(), `Please do ${brief}`, clean(number));
    expect(log(repo)).toContain('not as a brief');

    const a = open();
    finish(a.repo, a.brief, clean(a.number));
    const mangled = 'Now: [clud-bug review cb-abcdef-1] repository: nowhere';
    hook(event(a.repo, [said(a.brief), did(), later(mangled)], 'Done.'));
    expect(log(a.repo)).toContain('cb-abcdef-1 was mentioned');
  });

  test('a follow-up question after a saved answer writes no line', () => {
    const { repo, brief, number } = open();
    const first = [said(brief), handback(clean(number))];
    hook(event(repo, first, 'Done.'));
    hook(event(repo, [...first, later('How sure are you?'), did()], 'Very sure.'));
    hook(event(repo, [...first, later(`In clud-bug review ${number}, how sure?`), handback('Certain.')], 'Done.'));
    hook(event(repo, [...first, later('Say it again.'), handback(clean(number))], 'Done.'));
    expect(log(repo)).toBe('');
    hook(event(repo, [...first, later('Sure?'), handback(clean(number, { findings: [{ ...bug, blocks: false }] }))], 'Done.'));
    expect(log(repo)).toMatch(/never replaced/);
    expect(readReview(repo, number).result).toBe('clean');
  });

  test.each([
    ['another review number', () => clean('cb-000000-1'), /answers review cb-000000-1/],
    ['no JSON block', () => 'All good.', /doesn't end with a JSON block/],
    ['words after the block', (n) => `${clean(n)}\nAlso fine.`, /doesn't end with a JSON block/],
    ['a finding with a part missing', (n) => clean(n, { findings: [{ file: 'a' }] }), /each finding needs/],
    ['no "not_checked"', (n) => block({ review: n, findings: [] }), /"not_checked"/],
  ])('refuses %s', (_, report, why) => {
    const { repo, brief, number } = open();
    finish(repo, brief, report(number));
    expect(saved(repo, `${number}.refused.json`).refused).toMatch(why);
    expect(existsSync(join(folder(repo), `${number}.answer.json`))).toBe(false);
  });

  test('refuses one message that holds two briefs', () => {
    const { repo, briefs, numbers } = open('--second', 'money');
    finish(repo, briefs.join('\n\n'), clean(numbers[0]));
    expect(saved(repo, `${numbers[0]}.refused.json`).refused).toMatch(/more than one brief/);
  });

  test('the same agent can finish an answer that could not be read', () => {
    const { repo, brief, number } = open();
    const first = [said(brief), handback('cut off')];
    hook(event(repo, first, 'cut off'));
    hook(event(repo, [...first, later('Finish it.')], clean(number)));
    expect(readReview(repo, number).result).toBe('clean');
  });

  test('a readable answer is never replaced', () => {
    const { repo, brief, number } = open();
    finish(repo, brief, clean(number, { findings: [bug] }));
    finish(repo, brief, clean(number), { agent_id: 'agent2' });
    expect(readReview(repo, number)).toMatchObject({ result: 'findings', reviewers: [{ agent: 'agent1' }] });
    expect(log(repo)).toMatch(/never replaced/);
  });

  test('review shows the lines the hook left', () => {
    const { repo, head, brief } = open();
    finish(repo, brief, 'All good.');
    expect(review(repo, head).stderr).toMatch(/clud-bug: .*doesn't count/);
  });

  test('review leaves out the lines older than a day', () => {
    const { repo, head } = open();
    const at = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
    writeFileSync(join(folder(repo), 'problems.log'), `${at(25)} stale line\n${at(1)} fresh line\n`);
    const { stderr } = review(repo, head);
    expect(stderr).toContain('fresh line');
    expect(stderr).not.toContain('stale line');
  });

  test('finds the repository from the brief when the agent finishes somewhere else', () => {
    const { repo, brief, number } = open();
    finish(temp(), brief, clean(number));
    expect(readReview(repo, number).result).toBe('clean');
  });

  test('a worktree shares its repository\'s records', () => {
    const { repo } = repoWith();
    const head = commit(repo, { 'b.txt': 'two\n' });
    const tree = join(temp(), 'tree');
    git(repo, 'worktree', 'add', '-q', '--detach', tree);
    const { briefs, numbers } = review(tree, head);
    expect(briefs[0]).toContain(`repository: ${tree}\n`);
    finish(tree, briefs[0], clean(numbers[0]));
    git(repo, 'worktree', 'remove', tree);
    expect(readReview(repo, numbers[0]).result).toBe('clean');
  });

  test('agents finishing in the same second: each answer lands, and 1 wins a shared number', async () => {
    const { repo, briefs, numbers } = open('--second', 'money');
    const start = (input) => new Promise((done) => {
      const child = spawn('node', [MAIN, 'hook', 'agent-finished']);
      child.on('close', done);
      child.stdin.end(input);
    });
    const inputs = [0, 1].flatMap((i) => Array.from({ length: 6 }, (_, k) =>
      event(repo, [said(briefs[i])], clean(numbers[i], { findings: [{ ...bug, line: k + 1 }] }), { agent_id: `agent${i}-${k}` })));
    expect(await Promise.all(inputs.map(start))).toEqual(Array(12).fill(0));
    expect(readReview(repo, numbers[0]).result).toBe('findings');
    // The other 10 say something blocks too, so each is kept.
    expect(log(repo).match(/so it holds the landing too/g)).toHaveLength(10);
    for (const number of numbers) expect(readdirSync(folder(repo)).filter((f) => f.startsWith(number) && f.endsWith('.refused.json'))).toHaveLength(5);
    expect(readdirSync(folder(repo)).filter((f) => f.startsWith('.'))).toEqual([]);
  });
});

describe('a hook with nothing to save', () => {
  test('is silent, exits 0, and writes nothing', () => {
    const { repo } = repoWith();
    for (const input of ['', 'not json', '{}', 'null']) hook(input);
    finish(repo, 'Fix the bug.', 'Done.');
    // A brief the agent only read, in a tool result, was not asked of it.
    const other = open();
    hook(event(repo, [said('Read it.'), did(), said([{ type: 'tool_result', content: other.brief }])], 'ok'));
    expect(existsSync(folder(repo))).toBe(false);
    expect(log(other.repo)).toBe('');
  });

  test('leaves a line when the transcript or the brief is gone', () => {
    const { repo, brief, number } = open();
    hook(JSON.stringify({ hook_event_name: 'SubagentStop', cwd: repo, agent_id: 'a9', agent_transcript_path: join(repo, 'gone') }));
    expect(log(repo)).toMatch(/a9 finished, but its transcript couldn't be read/);
    rmSync(join(folder(repo), `${number}.brief.json`));
    finish(repo, brief, clean(number));
    expect(log(repo)).toMatch(/no such brief/);
    finish(repo, brief.replace(repo, join(repo, 'moved')), clean(number));
    expect(log(repo)).toMatch(/no such brief in .*moved/);
  });
});

describe('a second look', () => {
  /** One review that found a bug, then a fix for it. */
  function fixed(files = { 'a.txt': 'fixed\n' }, ...args) {
    const first = open(...args);
    finish(first.repo, first.brief, clean(first.number, { findings: [bug] }));
    if (first.briefs[1]) finish(first.repo, first.briefs[1], clean(first.numbers[1]), { agent_id: 'agent2' });
    const fix = commit(first.repo, files);
    return { ...first, fix, second: review(first.repo, fix, '--after', first.number) };
  }
  const answer = (number, status, why = '') => clean(number, { earlier: [{ n: 1, status, why }] });

  test('is 1 brief on the fix, with the earlier findings numbered', () => {
    const { head, fix, number, second } = fixed();
    expect(second.briefs).toHaveLength(1);
    expect(second.briefs[0]).toContain(`Commit: ${fix}\nStart: ${head} (the commit reviewed as ${idOf(number)})`);
    expect(second.briefs[0]).toContain('Look for: at the fix only: anything that could break');
    expect(second.briefs[0]).toContain('1. a.txt:1 wrong total (certain; blocks)');
    expect(second.briefs[0]).toContain('"earlier"');
  });

  test('keeps the risk the first review named', () => {
    const { second } = fixed(undefined, '--second', 'money');
    expect(second.briefs).toHaveLength(1);
    expect(second.briefs[0]).toContain('Also this risk: money.');
  });

  test('takes a second reviewer for a risk the fix brings in, who looks only at that', () => {
    const { repo, number, second } = fixed({ 'a.txt': 'fixed\n', '.claude/x.json': '{}\n' }, '--second', 'money');
    expect(second.briefs).toHaveLength(2);
    expect(second.briefs[0]).toContain('Also this risk: money.');
    expect(second.briefs[0]).toContain('1. a.txt:1 wrong total');
    expect(second.briefs[1]).toContain('Look for: at the fix only, and only this risk: a change to the checks.');
    expect(second.briefs[1]).not.toMatch(/Earlier findings|"earlier"|money/);

    finish(repo, second.briefs[0], answer(second.numbers[0], 'fixed'), { agent_id: 'agent1b' });
    expect(readReview(repo, second.numbers[0]).result).toBe('not reviewed');
    finish(repo, second.briefs[1], clean(second.numbers[1]), { agent_id: 'agent3' });
    expect(readReview(repo, second.numbers[0])).toMatchObject({ result: 'clean', findings: [] });

    // Both risks have now been named, so a further fix that touches them takes 1.
    const again = commit(repo, { '.claude/x.json': '[]\n' });
    expect(review(repo, again, '--after', second.numbers[0]).briefs).toHaveLength(1);
    expect(number).toBeTruthy();
  });

  test('counts a risk the first review named, or listed among the usual ones, as not new', () => {
    const named = fixed({ '.claude/x.json': '{}\n' }, '--second', 'a change to the checks');
    expect(named.second.briefs).toHaveLength(1);

    const { repo } = repoWith({});
    const first = review(repo, commit(repo, { 'b.txt': 'two\n' }));
    finish(repo, first.briefs[0], clean(first.numbers[0]));
    finish(repo, first.briefs[1], clean(first.numbers[1]), { agent_id: 'agent2' });
    const fix = commit(repo, { '.claude/x.json': '{}\n' });
    expect(review(repo, fix, '--after', first.numbers[0]).briefs).toHaveLength(1);
  });

  test.each([
    ['fixed', '', 'clean', []],
    ['not real', 'the total is right', 'clean', []],
    ['still open', '', 'findings', [bug]],
  ])('an earlier finding marked %s', (status, why, result, findings) => {
    const { repo, second } = fixed();
    finish(repo, second.briefs[0], answer(second.numbers[0], status, why), { agent_id: 'agent2' });
    expect(readReview(repo, second.numbers[0])).toMatchObject({ result, findings });
  });

  test('every earlier finding has to be answered, and not real has to say why', () => {
    for (const report of [(n) => clean(n), (n) => answer(n, 'not real')]) {
      const { repo, second } = fixed();
      finish(repo, second.briefs[0], report(second.numbers[0]));
      expect(readReview(repo, second.numbers[0])).toMatchObject({ result: 'not reviewed', findings: [bug] });
    }
  });

  test('the agent that did the earlier review may answer, and another that was at work may not', () => {
    for (const [agent_id, result] of [['agent1', 'clean'], ['agent7', 'not reviewed']]) {
      const { repo, brief, number, second } = fixed();
      const entries = [said(brief), handback(clean(number, { findings: [bug] })), later(second.briefs[0]), handback(answer(second.numbers[0], 'fixed'))];
      hook(event(repo, entries, 'Done.', { agent_id }));
      expect(readReview(repo, second.numbers[0]).result).toBe(result);
    }
  });

  test('an earlier handback is not taken as the answer to the second look', () => {
    const { repo, brief, number, second } = fixed();
    const n = second.numbers[0];
    hook(event(repo, [said(brief), handback(clean(number)), later(second.briefs[0]), did()], answer(n, 'fixed')));
    expect(readReview(repo, n).result).toBe('clean');
  });

  test('is refused after a review that did not happen, or for a commit that does not build on it', () => {
    const { repo, head, number } = open();
    const fix = commit(repo, { 'a.txt': 'fixed\n' });
    expect(run(repo, 'review', fix, '--after', number).stderr).toContain(`${idOf(number)} is not reviewed, so there is nothing to take a second look after (Beetle, reviewer ${number}: no answer yet; `);
    expect(run(repo, 'review', fix, '--after', 'cb-000000').stderr).toMatch(/there is no review/);
    finish(repo, saved(repo, `${number}.brief.json`).text, clean(number));
    git(repo, 'reset', '-q', '--hard', `${head}~1`);
    expect(run(repo, 'review', commit(repo, { 'c.txt': 'x\n' }), '--after', number).stderr).toMatch(/doesn't build on/);
  });
});

const use = (name, input) => did({ type: 'tool_use', name, input });
const bash = (command) => use('Bash', { command });

describe('an agent that wrote any of the change', () => {
  /** agent1 reviews, the chat says `message`, it uses `tools`, then gets the second look. */
  function between(tools, { message = 'Fix it.', during = [], setUp } = {}) {
    const first = open();
    finish(first.repo, first.brief, clean(first.number, { findings: [bug] }));
    const fix = commit(first.repo, { 'a.txt': 'fixed\n' });
    const second = review(first.repo, fix, '--after', first.number);
    const n = second.numbers[0];
    const outside = temp();
    setUp?.(first.repo, outside);
    const at = (e) => JSON.parse(JSON.stringify(e).replaceAll('$REPO', first.repo).replaceAll('$OUT', outside));
    const entries = [said(first.brief), ...during.map(at), handback(clean(first.number, { findings: [bug] })), later(message), ...tools.map(at),
      later(second.briefs[0]), handback(clean(n, { earlier: [{ n: 1, status: 'fixed', why: '' }] }))];
    hook(event(first.repo, entries.map((e) => ({ cwd: first.repo, ...e })), 'Done.'));
    return { repo: first.repo, number: n, first };
  }

  test.each([
    ['edits a file', [use('Edit', { file_path: '$REPO/a.txt' })]],
    ['writes a file by a relative name', [use('Write', { file_path: 'a.txt' })]],
    ['writes even a scratch file', [use('Write', { file_path: '$OUT/n.txt' })]],
    ['runs a shell command, even one that only reads', [bash('git log --oneline')]],
    ['hands the work to another agent', [use('Agent', { prompt: 'fix it' })]],
  ])('cannot take the second look when, between reviews, it %s', (_, tools) => {
    const { repo, number } = between(tools);
    expect(saved(repo, `${number}.refused.json`).refused).toMatch(/wrote in the repository/);
  });

  test.each([['Edit'], ['Write'], ['MultiEdit'], ['NotebookEdit']])('cannot when it used %s in the repository during its first review', (tool) => {
    const { repo, number } = between([], { during: [use(tool, { [tool === 'NotebookEdit' ? 'notebook_path' : 'file_path']: '$REPO/a.txt' })] });
    expect(saved(repo, `${number}.refused.json`).refused).toMatch(/wrote in the repository/);
  });

  test('cannot when it edited a worktree of the repository that is not under a temporary folder', () => {
    const { repo, number } = between([], {
      during: [use('Edit', { file_path: '/nonexistent-small/wt/a.txt' })],
      setUp: (repo) => {
        const meta = join(repo, '.git', 'worktrees', 'wt');
        mkdirSync(meta, { recursive: true });
        writeFileSync(join(meta, 'gitdir'), '/nonexistent-small/wt/.git\n');
        writeFileSync(join(meta, 'commondir'), '../..\n');
        writeFileSync(join(meta, 'HEAD'), `${git(repo, 'rev-parse', 'HEAD')}\n`);
      },
    });
    expect(saved(repo, `${number}.refused.json`).refused).toMatch(/wrote in the repository/);
  });

  test.each([
    ['only reads between reviews', { tools: [use('Read', { file_path: '$REPO/a.txt' }), use('Grep', { pattern: 'x' }), use('Glob', { pattern: '*' })] }],
    ['runs any shell command during a review', { during: [bash('npm test 2>&1 | tail -5'), bash("sed -i '' s/a/b/ a.txt && git commit -am x"), bash("python3 - <<'X'\nopen('a.txt','w').write('b')\nX")] }],
    ['edits a copy outside the repository', { during: [use('Edit', { file_path: '$OUT/a.txt' })] }],
    ['edits a worktree under a temporary folder', { during: [use('Edit', { file_path: '$OUT/tree/a.txt' })], setUp: (repo, outside) => git(repo, 'worktree', 'add', '-q', '--detach', join(outside, 'tree')) }],
  ])('still counts when it %s', (_, { tools = [], ...more }) => {
    const { repo, number } = between(tools, more);
    expect(readReview(repo, number).result).toBe('clean');
  });

  test('has everything the chat said to it saved, from the earlier brief on', () => {
    const { repo, number, first } = between([], { message: 'What did you mean?' });
    const { asked } = saved(repo, `${number}.answer.json`);
    expect(asked).toContain(first.brief);
    expect(asked).toContain('What did you mean?');
  });
});

describe('after the first round of reviews', () => {
  test('--after a review that already has a second look names that one', () => {
    const { repo, brief, number } = open();
    finish(repo, brief, clean(number, { findings: [bug] }));
    const second = review(repo, commit(repo, { 'a.txt': 'fixed\n' }), '--after', number);
    finish(repo, second.briefs[0], clean(second.numbers[0], { earlier: [{ n: 1, status: 'fixed', why: '' }] }));
    const r = run(repo, 'review', commit(repo, { 'a.txt': 'again\n' }), '--after', number);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`${idOf(number)} already has a second look, ${idOf(second.numbers[0])}`);
  });

  test('2 answer blocks that differ cannot be read, and 2 equal ones can', () => {
    const a = open();
    finish(a.repo, a.brief, `${clean(a.number, { findings: [bug] })}\n\nOn reflection:\n\n${clean(a.number)}`);
    expect(saved(a.repo, `${a.number}.refused.json`).refused).toMatch(/more than one answer block/);
    const b = open();
    finish(b.repo, b.brief, `${clean(b.number)}\n\nAgain:\n\n${clean(b.number)}`);
    expect(readReview(b.repo, b.number).result).toBe('clean');
  });

  test.each([
    ['whole', (brief) => brief],
    ['as its first line', (brief) => brief.split('\n')[0]],
  ])('an agent sent the brief again, %s, after an unreadable answer is not at work on something else', (_, again) => {
    const { repo, brief, number } = open();
    const first = [said(brief), handback('cut off')];
    hook(event(repo, first, 'cut off'));
    hook(event(repo, [...first, later(again(brief)), handback(clean(number))], 'Done.'));
    expect(readReview(repo, number).result).toBe('clean');
  });

  test('an unknown key is refused by name, at any depth', () => {
    for (const [more, key] of [[{ result: 'clean' }, 'result'], [{ blocking: [bug] }, 'blocking'], [{ findings: [{ ...bug, severity: 'high' }] }, 'severity']]) {
      const { repo, brief, number } = open();
      finish(repo, brief, clean(number, more));
      expect(saved(repo, `${number}.refused.json`).refused).toContain(`it has a key we don't know: "${key}"`);
    }
  });
});

describe('a brief whose folder is gone', () => {
  test('is found through the folder the agent finished in', () => {
    const { repo } = repoWith();
    const head = commit(repo, { 'b.txt': 'two\n' });
    const tree = join(temp(), 'tree');
    git(repo, 'worktree', 'add', '-q', '--detach', tree);
    const { briefs, numbers } = review(tree, head);
    git(repo, 'worktree', 'remove', tree);
    finish(repo, briefs[0], clean(numbers[0]));
    expect(readReview(repo, numbers[0]).result).toBe('clean');
  });

  test('leaves a line in the home folder when neither leads anywhere, and review shows it', () => {
    const { repo, head, brief, number } = open();
    const home = temp();
    const gone = brief.replace(repo, join(temp(), 'gone'));
    hook(event(temp(), [said(gone), did()], clean(number)), { HOME: home });
    expect(readFileSync(join(home, '.clud-bug', 'problems.log'), 'utf8')).toContain(`an answer for ${number} was not saved`);
    const r = spawnSync('node', [MAIN, 'review', head], { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: home } });
    expect(r.stderr).toContain(`an answer for ${number} was not saved`);
  });
});

test('a line that cannot be logged does not cost a good answer', () => {
  const { repo, brief, number } = open();
  mkdirSync(join(folder(repo), 'problems.log'));
  hook(event(repo, [said(`${brief}\n\nAlso see clud-bug review cb-abcdef-1.`), did()], clean(number)));
  expect(readReview(repo, number).result).toBe('clean');
});

test('a landing branch whose settings cannot be read stops review by name', () => {
  const { repo } = repoWith({});
  git(repo, 'checkout', '-qb', 'join', 'dev');
  commit(repo, { [SETTINGS]: '{ nope' });
  git(repo, 'checkout', '-q', 'feat');
  const head = commit(repo, { 'b.txt': 'x\n' });
  const r = run(repo, 'review', head);
  expect(r.status).toBe(1);
  expect(r.stderr).toContain(`can't read ${SETTINGS} on join`);
  git(repo, 'checkout', '-qb', 'next', 'dev');
  commit(repo, { [SETTINGS]: JSON.stringify({ lands: 'next', since: 'abc' }) });
  expect(review(repo, head).briefs[0]).toContain('merge base with next');
});

test('personal git settings cannot hide a change from the files or the diff', () => {
  const { repo, dev } = repoWith();
  git(repo, 'update-index', '--add', '--cacheinfo', `160000,${dev},vendor`);
  git(repo, 'commit', '-qm', 'add a submodule');
  writeFileSync(join(repo, 'a.txt'), 'changed\n');
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-qm', 'change');
  for (const [key, value] of [['diff.ignoreSubmodules', 'all'], ['diff.external', 'false'], ['diff.noprefix', 'true'], ['color.diff', 'always'], ['diff.context', '0']]) {
    git(repo, 'config', key, value);
  }
  git(repo, 'replace', git(repo, 'rev-parse', 'HEAD:a.txt'), git(repo, 'rev-parse', 'dev:a.txt'));
  const { briefs } = review(repo, git(repo, 'rev-parse', 'HEAD'));
  expect(briefs[0]).toContain('- a.txt\n- vendor\n');
  const diff = spawnSync('sh', ['-c', /^Diff: (.*)$/m.exec(briefs[0])[1]], { encoding: 'utf8' });
  expect(diff.stderr).toBe('');
  expect(diff.stdout).toContain('+++ b/vendor');
  expect(diff.stdout).toContain('-one\n+changed');
  expect(diff.stdout).not.toContain('\u001b');
});

test.each(['db', 'db/', '/db', './db/', './/db', '/db/**', './db/*'])('a risky folder written "%s" covers everything under it', (folderName) => {
  const { repo } = repoWith({ [SETTINGS]: on({ risky: { [folderName]: 'saved data' } }) });
  const { briefs } = review(repo, commit(repo, { 'db/x/1.sql': 'x\n' }));
  expect(briefs[1]).toContain('only this risk: saved data.');
});
