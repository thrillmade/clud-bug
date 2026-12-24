// The hook before a merge or a push, through its stdin. Needs `npm run build` first.

import { spawnSync } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { cleanUp, commit, git, MAIN, setGh, SETTINGS, temp, world } from './small-kit.js';

// Each test starts many processes, and the machine may be busy.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

afterAll(cleanUp);

/** `on` is switched on, `off` isn't. Both clones sit on `feat`; GitHub also has `other/on` and `other/off`. */
let on, off;
beforeAll(() => {
  on = world();
  off = world({ settings: null });
  for (const w of [on, off]) {
    commit(w.repo, { 'b.txt': 'two\n' });
    git(w.repo, 'remote', 'add', 'fork', join(temp(), 'fork.git'));
    setGh(w, (s) => {
      s.repos['other/on'] = world().origin;
      s.repos['other/off'] = world({ settings: null }).origin;
    });
  }
});

function hook(w, command, more = {}) {
  const event = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: w.repo, ...more };
  const r = spawnSync('node', [MAIN, 'hook', 'before-command'], { input: JSON.stringify(event), encoding: 'utf8', env: w.env });
  expect(r.stdout).toBe('');
  return r;
}
function passes(w, command, more) {
  const r = hook(w, command, more);
  expect([r.status, r.stderr], command).toEqual([0, '']);
}
function refuses(w, command, why, more) {
  const r = hook(w, command, more);
  expect(r.status, `${command}\n${r.stderr}`).toBe(2);
  expect(r.stderr).toContain(why);
}

const fill = (command, w) => command.replaceAll('$REPO', w.repo);

describe('a merge of a pull request', () => {
  test.each([
    ['gh pr merge 7', 'use `clud-bug land 7`'],
    ['gh pr merge --squash --admin', 'use `clud-bug land <number>`'],
    ['cd $REPO && gh pr merge 7 --auto', 'land 7'],
    ['npm test; gh pr merge 7', 'land 7'],
    ['true || "gh" pr \'merge\' 7', 'land 7'],
    ["sh -c 'gh pr merge 7'", 'land 7'],
    ['bash -lc "cd $REPO && gh pr merge 7"', 'land 7'],
    ['echo "$(gh pr merge 7)"', 'land 7'],
    ['(gh pr merge 7)', 'land 7'],
    ['if true; then gh pr merge 7; fi', 'land 7'],
    ['GH_TOKEN=x timeout 30 gh pr merge 7', 'land 7'],
    ["bash <<'EOF'\ngh pr merge 7\nEOF", 'land 7'],
    ['gh -R acme/widget pr merge 7', 'land 7'],
    ['gh pr merge https://github.com/acme/widget/pull/7', 'land 7'],
    ['gh api -X PUT repos/acme/widget/pulls/7/merge', 'land 7'],
    ['gh api --method=PUT repos/{owner}/{repo}/pulls/7/merge', 'land 7'],
    ['gh api repos/acme/widget/pulls/7/merge -f merge_method=squash', 'land 7'],
    ['gh api repos/acme/widget/merges -f base=dev -f head=feat', 'land'],
    ['gh api graphql -f query="mutation { mergePullRequest(input: {}) { clientMutationId } }"', 'land'],
    ['gh -R other/on pr merge 7', 'land 7'],
    ['GH_REPO=other/on gh pr merge 7', 'land 7'],
    ['gh pr merge https://github.com/other/on/pull/7', 'land 7'],
    ['gh -R "$WHERE" pr merge 7', "can't tell which repository is merged"],
    ['cd "$WHERE" && gh pr merge 7', "can't tell which folder this runs in"],
  ])('is refused: %s', (command, why) => {
    refuses(on, fill(command, on), why);
  });

  test('is refused from a GitHub tool', () => {
    const tool = (repo) => ({ tool_name: 'mcp__github__merge_pull_request', tool_input: { owner: repo.split('/')[0], repo: repo.split('/')[1], pullNumber: 7 } });
    refuses(on, undefined, 'use `clud-bug land 7`', tool('acme/widget'));
    refuses(off, undefined, 'land 7', tool('other/on'));
    passes(on, undefined, tool('other/off'));
    passes(off, undefined, tool('acme/widget'));
  });

  test.each([
    'gh pr view 7',
    'gh pr create --title "merge dev" --body "then gh pr merge"',
    'git commit -m "gh pr merge 7"',
    'git commit -m "$(cat <<\'EOF\'\nIt\'s a fix (see gh pr merge 7\n\ngit push origin dev\nEOF\n)"',
    "cat <<EOF > notes.txt\ngh pr merge 7\nEOF",
    'grep -rn "gh pr merge" .',
    'echo gh pr merge 7 # gh pr merge 7',
    'gh pr merge --help',
    'gh pr merge 7 --disable-auto',
    'gh api repos/acme/widget/pulls/7/merge',
    'gh api -X GET repos/acme/widget/pulls/7/merge -f a=b',
    'gh -R other/off pr merge 7',
    'gh -R other/missing pr merge 7',
    'git merge origin/dev',
  ])('passes: %s', (command) => {
    passes(on, command);
  });

  test('passes where nothing is switched on, or there is no repository', () => {
    passes(off, 'gh pr merge 7');
    passes(on, 'gh pr merge 7', { cwd: temp() });
  });

  test('is refused when GitHub cannot say whether another repository is switched on', () => {
    setGh(on, (s) => (s.down = true));
    refuses(on, 'gh -R other/off pr merge 7', "can't ask GitHub whether other/off is switched on (gh: connection refused)");
    setGh(on, (s) => delete s.down);
  });
});

describe('a push', () => {
  test.each([
    'git push origin dev',
    'git push -u origin HEAD:dev',
    'git push origin +dev',
    'git push origin feat:refs/heads/dev',
    'git push origin refs/heads/dev',
    'git push -f origin "dev"',
    'git push --all',
    'git push --mirror origin',
    'git push origin --delete dev',
    'git push origin :dev',
    'git push origin :',
    "git push origin 'refs/heads/*:refs/heads/*'",
    'git push origin feat dev',
    'git -C $REPO push origin dev',
    'cd $REPO && git push origin dev',
    'git -c push.default=current push origin dev',
    'git add . && git commit -m x && git push origin dev',
    'sh -c "git push origin dev"',
    'git checkout dev && git push',
    'git switch dev; git push origin HEAD',
    'git checkout -B dev && git push',
    'git push origin "$SHA:dev"',
  ])('is refused: %s', (command) => {
    refuses(on, fill(command, on), 'this push moves dev; use `clud-bug land <number>`');
  });

  test.each([
    ['git push origin "$BRANCH"', "can't tell which branch this pushes to; write it out"],
    ['git push origin HEAD:$BRANCH', "can't tell which branch this pushes to"],
    ['git push "$REMOTE" feat', "can't tell where this pushes to"],
    ['cd "$DIR" && git push origin feat', "can't tell which folder this pushes from"],
    ['git checkout "$B" && git push', "can't tell which branch this pushes"],
  ])('is refused when it cannot tell: %s', (command, why) => {
    refuses(on, command, why);
  });

  test.each([
    'git push',
    'git push origin feat',
    'git push -u origin HEAD',
    'git push origin dev:feat',
    'git push origin --delete feat',
    'git push --tags',
    'git push origin tag dev',
    'git push origin dev-2',
    'git push --dry-run origin dev',
    'git push fork dev',
    'git checkout a.txt && git push',
    'git log --grep "git push origin dev"',
    'git commit -m "push dev"',
  ])('passes: %s', (command) => {
    passes(on, command);
  });

  test('with no branch, goes by the current one and by git\'s own push settings', () => {
    const w = world();
    git(w.repo, 'checkout', '-q', 'dev');
    refuses(w, 'git push', 'this push moves dev');
    refuses(w, 'git push origin', 'moves dev');
    refuses(w, 'git push origin HEAD', 'moves dev');
    // Checking out a file moves to no other branch.
    refuses(w, 'git checkout a.txt && git push', 'moves dev');
    git(w.repo, 'checkout', '-q', 'feat');
    passes(w, 'git push');
    for (const [key, value] of [['push.default', 'matching'], ['remote.origin.push', 'refs/heads/feat:refs/heads/dev']]) {
      git(w.repo, 'config', key, value);
      refuses(w, 'git push', 'moves dev');
      git(w.repo, 'config', '--unset', key);
    }
    git(w.repo, 'config', 'push.default', 'upstream');
    git(w.repo, 'branch', '-q', '--set-upstream-to=origin/dev');
    refuses(w, 'git push', 'moves dev');
    git(w.repo, 'config', 'push.default', 'nothing');
    git(w.repo, 'checkout', '-q', 'dev');
    passes(w, 'git push');
  });

  test('passes where nothing is switched on, variables and all', () => {
    passes(off, 'git push origin dev');
    passes(off, 'git push origin "$BRANCH"');
    passes(on, 'git push origin dev', { cwd: temp() });
  });
});

describe('a variable set to plain text earlier in the same command', () => {
  test.each([
    'W=$REPO; cd $W && git push origin feat/x',
    'export W="$REPO" && git -C "${W}" push origin feat/x',
    'B=feat/x; git push origin $B',
    'P=feat; git push origin HEAD:${P}/x',
    'R=other/off; gh -R $R pr merge 7',
    'R=other/off; GH_REPO=$R gh pr merge 7',
    'R=other/off; gh api -X PUT repos/$R/pulls/7/merge',
  ])('is followed: %s', (command) => {
    passes(on, fill(command, on));
  });

  test.each([
    ['W=$REPO; cd $W && git push origin dev', 'moves dev'],
    ['B=dev; git push origin "$B"', 'moves dev'],
    ['A=de; B=${A}v; git push origin $B', 'moves dev'],
    ['R=other/on; gh -R "$R" pr merge 7', 'land 7'],
  ])('can still be refused: %s', (command, why) => {
    refuses(on, fill(command, on), why);
  });

  test('is followed in a repository that is not switched on too', () => {
    passes(off, fill('W=$REPO; cd $W && git push origin feat/x', off));
  });

  test.each([
    ['W=$(pwd); cd $W && git push origin feat', 'which folder'],
    ['cd $NEVER && git push origin feat', 'which folder'],
    ['B=feat; B=$(git branch --show-current); git push origin $B', 'which branch'],
    ['B=feat; B+=x; git push origin $B', 'which branch'],
    ['B=feat; for B in dev; do git push origin $B; done', 'which branch'],
    ['B=feat; read B; git push origin $B', 'which branch'],
    ['B=feat git push origin $B', 'which branch'],
  ])('stays unknown: %s', (command, why) => {
    refuses(on, command, why);
  });
});

describe('a merge or a push held in a variable', () => {
  const merging = 'mutation { mergePullRequest(input: {}) { clientMutationId } }';
  const reading = 'query { viewer { login } }';
  const held = (text) => `$(cat <<'EOF'\n${text}\nEOF\n)`;

  test.each([
    [`Q='${merging}'; gh api graphql -f query="$Q"`, 'use `clud-bug land'],
    [`Q=${held(merging)}; gh api graphql -f query="$Q"`, 'use `clud-bug land'],
    [`gh api graphql -f query="${held(merging)}"`, 'use `clud-bug land'],
    ['gh api graphql -f query="$NEVER"', 'use `clud-bug land'],
    ['Q=$(cat q.graphql); gh api graphql -f query="$Q"', 'use `clud-bug land'],
    ['CMD="git push origin dev"; eval "$CMD"', 'moves dev'],
    ['CMD="git push origin dev"; $CMD', 'moves dev'],
    ['CMD="git push origin dev"; bash -c "$CMD"', 'moves dev'],
    ['CMD="gh pr merge 7"; $CMD', 'land 7'],
    [`eval "${held('git push origin dev')}"`, 'moves dev'],
    ['CMD=$(echo git push origin dev); eval "$CMD"', "can't tell what runs"],
    ['CMD=$(echo git push origin dev); $CMD', "can't tell what runs"],
    ['"$GIT" push origin dev', "can't tell what runs"],
    ['bash -c "$NEVER" && git push origin feat', "can't tell what runs"],
  ])('is refused: %j', (command, why) => {
    refuses(on, command, why);
    passes(off, command);
  });

  test.each([
    `Q='${reading}'; gh api graphql -f query="$Q"`,
    `Q=${held(reading)}; gh api graphql -f query="$Q"`,
    'gh api graphql -f query="query { repository(name: \\"$NAME\\") { id } }"',
    'gh api graphql -f query="mutation { resolveReviewThread(input: {threadId: \\"$ID\\"}) { thread { id } } }"',
    'CMD="ls -la"; $CMD && git push origin feat',
    'CMD="git push origin feat"; eval "$CMD"',
    `$LINTER src && gh api graphql -f query="${reading}"`,
    'eval "$(ssh-agent -s)" && git push origin feat',
    '"$PWD/scripts/check.sh" && git push origin feat',
  ])('passes: %j', (command) => {
    passes(on, command);
  });
});

const inOff = (command) => fill(command, on).replaceAll('$OFF', off.repo);

describe('the folder the line is in', () => {
  test.each([
    'cd $HOME && git push origin dev',
    'cd "$(git rev-parse --show-toplevel)" && git push origin feat/x',
  ])('is known: %s', (command) => {
    passes(on, command);
  });

  test.each([
    'cd "$(git rev-parse --show-toplevel)" && git push origin dev',
    'W=$(git rev-parse --show-toplevel); cd $W && git push origin dev',
    'cd $OFF && cd - && git push origin dev',
    '(cd $OFF && true) && git push origin dev',
    'x=$(cd $OFF && pwd); git push origin dev',
    'bash -c "cd $OFF"; git push origin dev',
    'pushd $OFF; popd; git push origin dev',
  ])('is still this one: %s', (command) => {
    refuses(on, inOff(command), 'this push moves dev');
  });

  test('that cannot be known matters only where the line starts in a switched-on repository', () => {
    for (const command of ['cd $NEVER && git push origin dev', 'cd $NEVER && gh pr merge 7', 'git -C $NEVER push']) passes(off, command);
    refuses(on, 'cd $NEVER && gh pr merge 7', 'which folder');
  });

  test.each([
    ['git worktree add ../wt dev && cd ../wt && git push origin dev', 'moves dev'],
    ['git worktree add ../wt dev && cd ../wt && git push', 'moves dev'],
    ['cd ../not-there && gh pr merge 7', 'land 7'],
  ])('that is not there yet is judged by the one the line started in: %s', (command, why) => {
    refuses(on, command, why);
  });

  test('that is not there yet lets a new branch be pushed', () => {
    passes(on, 'git worktree add ../wt -b feat/y && cd ../wt && git push -u origin HEAD');
  });
});

describe('the same repository and branch by another name', () => {
  test('a remote with another address for it', () => {
    const w = world();
    git(w.repo, 'remote', 'add', 'ssh', 'git@github.com:acme/widget.git');
    refuses(w, 'git push ssh dev', 'this push moves dev');
  });

  test.each([
    'git checkout - && git push',
    'git checkout dev && git checkout feat && git switch - && git push',
    'git switch --track origin/dev && git push',
    'git checkout -t origin/dev && git push',
  ])('moves dev: %s', (command) => {
    refuses(on, command, 'this push moves dev');
  });
});

describe('a program behind a wrapper', () => {
  test.each([
    'sudo -u root git push origin dev',
    'env -i PATH=/usr/bin git push origin dev',
    'xargs -I {} git push origin dev',
    'timeout -s KILL 30 git push origin dev',
    'sudo -u x bash -c "git push origin dev"',
    'time -p git push origin dev',
  ])('is found: %s', (command) => {
    refuses(on, command, 'this push moves dev');
  });

  test('is not looked for after if, then, or do', () => {
    passes(on, 'for x in a; do echo git push origin dev; done');
  });
});

describe('quotes and heredocs', () => {
  test.each([
    ["echo $'it\\'s' && git push origin dev"],
    ["echo 'oops\ngit push origin dev"],
    ['echo "oops\ngit push origin dev'],
    ['cat <<EOF\ngit push origin dev'],
    ['bash <<EOF | tee log\ngit push origin dev\nEOF'],
    ['sudo -u x bash <<EOF\ngit push origin dev\nEOF'],
    ['cat <<EOF | bash\ngit push origin dev\nEOF'],
  ])('do not hide what follows: %j', (command) => {
    refuses(on, command, 'this push moves dev');
  });
});

describe('other ways of saying it', () => {
  test.each([
    ['git --git-dir=$REPO/.git push origin dev', 'moves dev'],
    ['git --git-dir $REPO/.git push origin dev', 'moves dev'],
    ['GIT_DIR=$REPO/.git git push origin dev', 'moves dev'],
    ['export GIT_DIR=$REPO/.git; git push origin dev', 'moves dev'],
    ['export GH_REPO=other/on; gh pr merge 7', 'land 7'],
  ])('from somewhere else: %s', (command, why) => {
    refuses(off, fill(command, on), why);
  });

  test.each([
    ['gh api -X PUT repos/:owner/:repo/pulls/7/merge', 'land 7'],
    ["gh api -X PUT 'repos/{owner}/{repo}/pulls/7/merge?x=1'", 'land 7'],
    ['git push --recurse-submodules check origin dev', 'moves dev'],
    ['git push origin {dev,feat}', 'which branch'],
    ['git push origin feat:{dev,x}', 'which branch'],
    ['gh api graphql -F query=@q.graphql', 'use `clud-bug land'],
    ['gh api graphql --input body.json', 'use `clud-bug land'],
  ])('here: %s', (command, why) => {
    refuses(on, command, why);
  });

  test('passes a query from a file where nothing is switched on', () => {
    passes(off, 'gh api graphql -F query=@q.graphql');
  });
});

describe('the hooks as the page gives them', () => {
  const page = readFileSync(fileURLToPath(new URL('../docs/review-record.md', import.meta.url)), 'utf8');
  const block = [...page.matchAll(/^```json\n([\s\S]*?)^```$/gm)].map((m) => m[1]).find((j) => j.includes('PreToolUse'));
  const hooks = () => JSON.parse(block).hooks;
  const shim = (body) => {
    const bin = temp();
    writeFileSync(join(bin, 'clud-bug'), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, 'clud-bug'), 0o755);
    return `${bin}:/usr/bin:/bin`;
  };
  const send = (command, path, input) => spawnSync('/bin/sh', ['-c', command], { input, encoding: 'utf8', env: { ...on.env, PATH: path } });
  const before = (command, path) => send(hooks().PreToolUse[0].hooks[0].command, path, JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: on.repo }));
  const installed = () => shim(`exec '${process.execPath}' '${MAIN}' "$@"`);
  const missing = '/usr/bin:/bin';

  test('are set to block on a timeout, for Bash and the merge tools', () => {
    const [{ matcher, hooks: [hook] }] = hooks().PreToolUse;
    expect(hook).toMatchObject({ type: 'command', timeout: 30, onFailure: 'block' });
    for (const tool of ['Bash', 'mcp__github__merge_pull_request']) expect(tool).toMatch(new RegExp(`^(${matcher})$`));
    expect(hooks().SubagentStop[0].hooks[0].onFailure).toBeUndefined();
  });

  test.each([['missing', () => missing], ['crashing', () => shim('exit 1')]])('refuse only merges and pushes when clud-bug is %s', (_, path) => {
    const plain = before('ls -la', path());
    expect([plain.status, plain.stderr]).toEqual([0, '']);
    for (const command of ['git push origin feat', 'gh pr MERGE 7', 'gh api graphql -F query=@q.graphql']) {
      const r = before(command, path());
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('clud-bug: the check could not run');
    }
  });

  test('work with clud-bug there', () => {
    const path = installed();
    for (const command of ['ls -la', 'git push origin feat']) {
      const r = before(command, path);
      expect([r.status, r.stderr], command).toEqual([0, '']);
    }
    const r = before('git push origin dev', path);
    expect([r.status, r.stderr]).toEqual([2, 'clud-bug: this push moves dev; use `clud-bug land <number>`\n']);
  });

  test('never block when an agent finishes', () => {
    const { command } = hooks().SubagentStop[0].hooks[0];
    for (const path of [missing, shim('exit 2'), installed()]) expect(send(command, path, '{}').status).toBe(0);
  });
});

describe('the hook', () => {
  test('passes in silence anything that mentions neither word, even unreadable input', () => {
    passes(on, 'ls -la && git status');
    const r = spawnSync('node', [MAIN, 'hook', 'before-command'], { input: 'nonsense', encoding: 'utf8' });
    expect([r.status, r.stdout, r.stderr]).toEqual([0, '', '']);
  });

  test('refuses when it crashes', () => {
    const r = spawnSync('node', [MAIN, 'hook', 'before-command'], { input: '{"command": "git push', encoding: 'utf8' });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('the check crashed');
    // No git to ask is a crash too, not "no repository".
    const none = spawnSync(process.execPath, [MAIN, 'hook', 'before-command'], {
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push origin dev' }, cwd: on.repo }),
      encoding: 'utf8',
      env: { PATH: temp() },
    });
    expect(none.status).toBe(2);
  });

  test('refuses when the settings on dev cannot be read', () => {
    const w = world({ settings: null });
    git(w.repo, 'checkout', '-q', 'dev');
    commit(w.repo, { [SETTINGS]: '{ nope' });
    git(w.repo, 'push', '-q', 'origin', 'dev');
    refuses(w, 'git push origin dev', "can't read .claude/skills/.clud-bug.json on dev");
  });
});
