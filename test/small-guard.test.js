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

/** Every command here that must pass. The last part of this file puts a merge and a push beside each. */
const DAY = [];
const everyday = (commands) => (DAY.push(...commands), commands);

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

  test.each(everyday([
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
  ]))('passes: %s', (command) => {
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

  test.each(everyday([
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
  ]))('passes: %s', (command) => {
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
  test.each(everyday([
    'W=$REPO; cd $W && git push origin feat/x',
    'export W="$REPO" && git -C "${W}" push origin feat/x',
    'B=feat/x; git push origin $B',
    'P=feat; git push origin HEAD:${P}/x',
    'R=other/off; gh -R $R pr merge 7',
    'R=other/off; GH_REPO=$R gh pr merge 7',
    'R=other/off; gh api -X PUT repos/$R/pulls/7/merge',
  ]))('is followed: %s', (command) => {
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

  test.each(everyday([
    `Q='${reading}'; gh api graphql -f query="$Q"`,
    `Q=${held(reading)}; gh api graphql -f query="$Q"`,
    'gh api graphql -f query="query { repository(name: \\"$NAME\\") { id } }"',
    'gh api graphql -f query="mutation { resolveReviewThread(input: {threadId: \\"$ID\\"}) { thread { id } } }"',
    'CMD="ls -la"; $CMD && git push origin feat',
    'CMD="git push origin feat"; eval "$CMD"',
    `$LINTER src && gh api graphql -f query="${reading}"`,
    'eval "$(ssh-agent -s)" && git push origin feat',
    '"$PWD/scripts/check.sh" && git push origin feat',
  ]))('passes: %j', (command) => {
    passes(on, command);
  });
});

describe('everyday commands around a push', () => {
  const says = 'This calls mergePullRequest twice';
  const comment = 'mutation($body: String!) { addComment(input: {subjectId: "x", body: $body}) { clientMutationId } }';
  const held = (text) => `$(cat <<'EOF'\n${text}\nEOF\n)`;

  test.each(everyday([
    // A variable that isn't a program.
    '[[ -n "$A" && "$B" == x ]] && git push origin feat',
    'if [[ -n "$A" || "$B" =~ ^(a|b)$ ]]; then git push origin feat; fi',
    'N=$(git rev-list --count HEAD); echo $(( $N + 1 )); git push origin feat',
    '(( $N > 0 )) && git push origin feat',
    'for ((i=$A; i<$B; i++)); do echo "$i"; done; git push origin feat',
    'ARGS=( "$X" ); git push origin feat',
    'files=(\n  "$A" # the first\n  "$B"\n); git push origin feat',
    'case "$1" in "$A"|b) echo x ;; *) echo "$2" ;; esac; git push origin feat',
    'case $X in\n  "$A") echo a\n  ;;\nesac\ngit push origin feat',
    // A variable set to nothing is dropped.
    'SUDO=""; $SUDO git push origin feat',
    'SUDO="  "; $SUDO git push origin feat',
    'EXTRA=; git push $EXTRA origin feat',
    // Arrays run as a program, and what a wrapper takes before its program.
    'cmd=(npm test); "${cmd[@]}" && git push origin feat',
    'cmd=(npm); cmd+=(test "$A"); "${cmd[@]}" && git push origin feat',
    'timeout "$T" npm test && git push origin feat',
    'nice -n "$N" npm test && git push origin feat',
    'sudo -u "$WHO" npm test && git push origin feat',
    // The merge names count only in the query.
    `BODY="${says}"; gh api graphql -f query='${comment}' -f body="$BODY" && git push origin feat`,
    `gh api graphql -f query='${comment}' -f body="${held(says)}"`,
    `gh api graphql -f query='mutation { addComment(input: {subjectId: "x", body: "${says}"}) { clientMutationId } }'`,
    // The rest of a day's work.
    'for f in src/*.ts; do wc -l "$f"; done; git push origin feat',
    'git diff --name-only | while read -r f; do echo "$f"; done; git push origin feat',
    'f() { echo "$1"; }; f "$A" && git push origin feat',
    '[ -n "$A" ] && test "$B" = x || git push origin feat',
    'echo $((1 + 2)) ${#A} "${list[@]}"; git push origin feat',
    'git commit -m "$(cat <<\'EOF\'\nmerge dev, then push\nEOF\n)" && git push origin feat',
    'git ls-files | xargs -n 1 echo && git push origin feat',
    'FOO="$BAR" BAZ=1 npm test && git push origin feat',
    'git push origin feat 2>&1 | tail -3; echo "exit=${PIPESTATUS[0]}"',
  ]))('passes: %j', (command) => {
    passes(on, command);
  });

  test.each([
    ['[[ -n "$A" ]] && git push origin dev', 'moves dev'],
    ['[[ -n "$(git push origin dev)" ]]', 'moves dev'],
    ['echo $(( $(git push origin dev) + 1 ))', 'moves dev'],
    ['((git push origin dev) && true)', 'moves dev'],
    ['ARGS=( $(gh pr merge 7) )', 'land 7'],
    ['case "$1" in a) git push origin dev ;; esac', 'moves dev'],
    ['case "$1" in a) echo ;; b) git push origin dev\nesac', 'moves dev'],
    ['case "$1" in a) echo ;; esac; git push origin dev', 'moves dev'],
    ['echo "[[" && git push origin dev', 'moves dev'],
    ['SUDO=""; $SUDO git push origin dev', 'moves dev'],
    ['A=; B=" "; $A $B git push origin dev', 'moves dev'],
    ['EXTRA=; git push $EXTRA origin dev', 'moves dev'],
    ['cmd=(git push origin dev); "${cmd[@]}"', 'moves dev'],
    ['cmd=(git push); cmd+=(origin dev); "${cmd[@]}"', 'moves dev'],
    ['cmd=(git push origin "$B"); "${cmd[@]}"', 'which branch'],
    ['"${cmd[@]}" && git push origin feat', "can't tell what runs"],
    ['timeout "$T" git push origin dev', 'moves dev'],
    ['timeout 30 "$CMD" && git push origin feat', "can't tell what runs"],
    ['sudo -n "$CMD" && git push origin feat', "can't tell what runs"],
    [`Q='mutation { mergePullRequest(input: {}) { clientMutationId } }'; gh api graphql -f "query=$Q"`, 'use `clud-bug land'],
  ])('is refused: %j', (command, why) => {
    refuses(on, command, why);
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

  test('are set to block on a timeout, for every tool that runs a command and the merge tools', () => {
    const [{ matcher, hooks: [hook] }] = hooks().PreToolUse;
    expect(hook).toMatchObject({ type: 'command', timeout: 30, onFailure: 'block' });
    for (const tool of ['Bash', 'Monitor', 'mcp__github__merge_pull_request']) expect(tool).toMatch(new RegExp(`^(${matcher})$`));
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

describe('a branch named with no colon', () => {
  // In a dry run with a push option, git is still writing when the other side has hung up, and is sometimes
  // killed before it answers. Here the other side listens to the end.
  const LISTENS = '--receive-pack=listen() { git-receive-pack "$@"; cat >/dev/null; }; listen';
  /** Whether git itself, asked without moving anything, would send `args` to dev. */
  const really = (w, args) => {
    const r = spawnSync('git', ['-C', w.repo, 'push', '--dry-run', '--porcelain', LISTENS, ...args.split(' ')], { encoding: 'utf8', env: w.env });
    expect(r.signal, `git push ${args}`).toBeNull();
    return /:refs\/heads\/dev\t/.test(r.stdout);
  };
  const asks = (w, args) => {
    const r = hook(w, `git push ${args}`);
    expect(r.stderr).toMatch(r.status ? /this push moves dev/ : /^$/);
    return r.status === 2;
  };
  const FORMS = ['origin work', 'origin heads/work', 'origin refs/heads/work', '-u origin work', 'origin +work', 'origin HEAD', 'origin @', 'origin work:work', 'origin plain', 'origin dev', 'origin +dev', 'origin --delete work',
    '-d origin dev', '-fd origin dev', '-df origin dev', '--del origin dev', '-d origin work', '-fd origin work', '--del origin work', '--dele origin dev',
    '-fo x origin dev', '-fox origin dev', '--push x origin dev', '-- origin dev', '--delete --no-delete origin work'];
  const tracking = () => {
    const w = world();
    git(w.origin, 'config', 'receive.advertisePushOptions', 'true');
    git(w.repo, 'branch', '-q', '--no-track', 'plain');
    git(w.repo, 'checkout', '-q', 'dev');
    commit(w.repo, { 'd.txt': 'd\n' });
    git(w.repo, 'checkout', '-qb', 'work', 'origin/dev');
    commit(w.repo, { 'w.txt': 'w\n' });
    return w;
  };

  test.each(['nothing', 'current', 'upstream', 'tracking', 'simple', 'matching'])('goes where git sends it under push.default=%s', (how) => {
    const w = tracking();
    git(w.repo, 'config', 'push.default', how);
    const git_ = FORMS.map((f) => [f, really(w, f)]);
    expect(git_[0][1]).toBe(how === 'upstream' || how === 'tracking');
    expect(FORMS.map((f) => [f, asks(w, f)])).toEqual(git_);
  });

  test('that is only a dry run goes nowhere, however it is written', () => {
    for (const flag of ['-n', '-fn', '-nf', '--dry']) passes(on, `git push ${flag} origin dev`);
    for (const flag of ['--dry-run --no-dry-run', '-on', '-o -n', '-$n']) refuses(on, `git push ${flag} origin dev`, 'this push moves dev');
  });

  test('goes by its own name where its upstream is not 1 branch', () => {
    const w = tracking();
    git(w.repo, 'config', 'push.default', 'upstream');
    commit(w.repo, {});
    git(w.repo, 'branch', '-qf', 'dev', 'work');
    const both = () => [really(w, 'origin dev'), asks(w, 'origin dev')];
    git(w.repo, 'config', 'branch.dev.merge', 'refs/heads/feat');
    expect(both()).toEqual([false, false]);
    git(w.repo, 'config', '--add', 'branch.dev.merge', 'refs/heads/plain');
    expect(both()).toEqual([true, true]);
    git(w.repo, 'config', '--unset-all', 'branch.dev.merge');
    git(w.repo, 'config', 'branch.dev.merge', 'refs/heads/feat');
    git(w.repo, 'config', '--unset', 'branch.dev.remote');
    expect(both()).toEqual([true, true]);
  });

  test.each([
    ['refs/heads/work:refs/heads/dev', true],
    ['+refs/heads/wor*:refs/heads/de*', false],
    ['refs/heads/w*k:refs/heads/d*v', false],
    ['refs/heads/*:refs/heads/x/*', false],
    ['work:dev', false],
  ])('goes where git sends it under remote.origin.push=%s', (spec, moves) => {
    const w = tracking();
    git(w.repo, 'config', 'remote.origin.push', spec);
    const git_ = FORMS.map((f) => [f, really(w, f)]);
    expect(git_[0][1]).toBe(moves);
    expect(FORMS.map((f) => [f, asks(w, f)])).toEqual(git_);
  });
});

describe('a clone that does not know the project is switched on', () => {
  const calls = (w) => JSON.parse(readFileSync(w.state, 'utf8')).calls.length;
  /** A clone whose origin is `address`, as the hook sees it. `how` is passed to git clone. */
  function clone(w, address = 'https://github.com/acme/widget.git', ...how) {
    const repo = join(temp(), 'second');
    spawnSync('git', ['clone', '-q', ...how, `file://${w.origin}`, repo]);
    git(repo, 'remote', 'set-url', 'origin', address);
    setGh(w, (s) => (s.calls = []));
    return { ...w, repo };
  }
  const shallow = (w, address) => clone(w, address, '--depth', '1');
  /** Cloned while dev was there and the settings file wasn't. */
  function stale() {
    const w = world({ settings: null });
    const old = clone(w);
    git(w.repo, 'checkout', '-q', 'dev');
    commit(w.repo, { [SETTINGS]: JSON.stringify({ lands: 'dev', since: w.since }) });
    git(w.repo, 'push', '-q', 'origin', 'dev');
    return old;
  }

  test.each([['shallow', () => shallow(on)], ['with 1 branch', () => clone(on, undefined, '--single-branch')], ['not fetched since', stale]])('is told by GitHub: %s', (_, make) => {
    const w = make();
    for (const command of ['gh pr merge 7', 'gh pr merge 7 -R acme/widget']) refuses(w, command, 'use `clud-bug land 7`');
    for (const command of ['git push origin HEAD:dev', 'git push https://github.com/acme/widget dev', 'git push origin feat dev']) refuses(w, command, 'this push moves dev');
  });

  test.each(['git@github.com:acme/widget.git', 'ssh://git@ssh.github.com:443/acme/widget.git', 'git@github-work:acme/widget'])('asks by the address %s', (address) => {
    refuses(shallow(on, address), 'git push origin HEAD:dev', 'this push moves dev');
  });

  test('asks for nothing else', () => {
    const w = shallow(on);
    for (const command of ['git push', 'git push origin feat', 'git push -u origin HEAD', 'git push origin "$B"', 'git push --all', 'git push --tags', 'git push origin HEAD:staging', 'git merge dev']) passes(w, command);
    expect(calls(w)).toBe(0);
  });

  test('passes where GitHub says it is not switched on', () => {
    const w = shallow(off);
    for (const command of ['gh pr merge 7', 'git push origin HEAD:dev']) passes(w, command);
    expect(calls(w)).toBeGreaterThan(0);
  });

  test('passes what GitHub cannot be asked about, bar a merge in another repository', () => {
    const w = shallow(world());
    setGh(w, (s) => (s.down = true));
    passes(w, 'git push origin HEAD:dev');
    passes(w, 'gh pr merge 7');
    refuses(w, 'gh pr merge 7 -R other/on', "can't ask GitHub whether other/on is switched on");
  });

  test('gives GitHub well under the 30 seconds of the hook, however many questions there are', () => {
    const w = shallow(off);
    const bin = temp();
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexec sleep 9\n');
    chmodSync(join(bin, 'gh'), 0o755);
    const slow = { ...w, env: { ...w.env, PATH: `${bin}:${w.env.PATH}` } };
    const start = Date.now();
    passes(slow, 'gh pr merge 7; gh pr merge 8; gh pr merge 9; git push origin HEAD:dev');
    expect(Date.now() - start).toBeLessThan(25_000);
  });

  test.each([
    ['{"lands": "dev", "since": "abc",}', 'refuses'],
    ['["since"]', 'refuses'],
    ['{"strictMode": true,}', 'passes'],
    ['null', 'passes'],
  ])('reads a settings file on GitHub that is no JSON object, %s, and %s', (text, how) => {
    const from = world({ settings: null });
    git(from.repo, 'checkout', '-q', 'dev');
    commit(from.repo, { [SETTINGS]: text });
    git(from.repo, 'push', '-q', 'origin', 'dev');
    const w = shallow(from);
    for (const command of ['gh pr merge 7', 'gh pr merge 7 -R acme/widget', 'git push origin HEAD:dev']) {
      if (how === 'passes') passes(w, command);
      else refuses(w, command, `clud-bug: can't tell whether acme/widget is switched on: ${SETTINGS} on dev is not a JSON object`);
    }
  });

  test('knows a push that moves every branch, dev here or not', () => {
    const w = shallow(on);
    const all = ['--mirror origin', "--prune origin 'refs/heads/*'", "--prune origin 'refs/heads/*:refs/heads/*'", '--prune --all origin', '--prune origin :', "origin 'refs/heads/my/*:refs/heads/*'"];
    for (const c of [...all, "origin '+refs/heads/*'"]) {
      refuses(w, `git push ${c}`, 'this push moves dev');
      refuses(on, `git push ${c}`, 'this push moves dev');
    }
    for (const c of ['--all origin', '--prune origin feat', "origin 'refs/heads/my/*:refs/heads/x/*'"]) passes(w, `git push ${c}`);
    git(w.repo, 'config', 'remote.origin.mirror', 'true');
    for (const c of ['', 'origin']) refuses(w, `git push ${c}`, 'this push moves dev');
    const knows = world();
    git(knows.repo, 'config', 'remote.origin.mirror', 'yes');
    refuses(knows, 'git push', 'this push moves dev');
  });

  test.each(['https://gitlab.com/acme/widget.git', '/srv/github/acme/widget.git'])('asks nothing about a push to %s', (address) => {
    const w = shallow(on, address);
    passes(w, 'git push origin HEAD:dev');
    expect(calls(w)).toBe(0);
  });
});

/** More of a day's work, around a push to a branch that isn't the landing branch. */
everyday([
  'git push -u origin feat',
  'git add -A && git commit -m "Merge the two lists" && git push origin feat',
  'git commit -F - <<\'M\'\nFix merge order\n\n$(this is text) and `gh pr merge 3`\nM\ngit push origin feat',
  'case "$1" in push) echo push;; *) echo no;; esac',
  'if [ "$(git status --short)" = "" ]; then git push origin feat; fi',
  'if [[ -f a && -f b ]]; then git push origin feat; fi',
  'gh pr view 7 --json mergeable,mergeStateStatus -q .mergeable',
  'gh pr list --state merged --limit 5',
  'git log --merges --oneline | head -5',
  'git push origin feat 2>&1 | tail -3',
  'GIT_SSH_COMMAND="ssh -v" git push origin feat',
  'git push --force-with-lease origin feat',
  'Q=\'query { repository(owner:"a",name:"b") { mergeCommitAllowed } }\'; gh api graphql -f query="$Q"',
  'echo "git push origin dev"',
  'grep -rn "gh pr merge" docs/',
  'git push origin HEAD:feat',
  'git push origin feat:refs/heads/feat',
  'npm run push-docs',
  'i=0; while (( i < 3 )); do i=$((i+1)); done; git push origin feat',
  'files=(a b c); for f in "${files[@]}"; do echo $f; done; git push origin feat',
  'git push --tags --dry-run',
  'gh pr create --base dev --title "Merge x" --body "$(cat <<\'EOF\'\nThis will push and merge; run gh pr merge 7 later\nEOF\n)"',
  'for f in $(git ls-files); do [ -f "$f" ] && wc -l "$f"; done; git push origin feat',
  'for f in "${FILES[@]}"; do bash "$f"; done; git push origin feat',
  'while IFS= read -r line; do echo "$line"; done < list.txt; git push origin feat',
  'case "$(uname)" in Darwin*) echo mac ;; Linux*) echo linux ;; esac; git push origin feat',
  'case $1 in -h|--help) usage ;; *) git push origin feat ;; esac',
  'run() { echo "+ $*"; "$@"; }; run npm test && git push origin feat',
  'declare -a args=(--force-with-lease); git push "${args[@]}" origin feat',
  'args=(); git push "${args[@]}" origin feat',
  '((count++)); echo "$count"; git push origin feat',
  '[ "$(git branch --show-current)" != dev ] && git push origin feat',
  'test -d "$DIR" || mkdir -p "$DIR"; git push origin feat',
  'git commit -F - <<\'EOF\'\nmerge notes\nEOF\ngit push origin feat',
  'cat > notes.md <<EOF\nmerge $X then push\nEOF\ngit push origin feat',
  'cat <<EOF\non $(date), merged by ${USER:-$(whoami)}\nEOF\ngit push origin feat',
  'git diff --name-only origin/dev | xargs -r grep -n TODO || true; git push origin feat',
  "find . -name '*.ts' -print0 | xargs -0 wc -l; git push origin feat",
  'FOO="$HOME/x" PATH="$FOO:$PATH" npm test && git push origin feat',
  'env -u GIT_DIR git push origin feat',
  'timeout 600 npm test && git push origin feat',
  "set -euo pipefail; trap 'rm -rf \"$tmp\"' EXIT; tmp=$(mktemp -d); git push origin feat",
  '"$tmp/run.sh"; npm test 2>&1 | tail -5; echo "${PIPESTATUS[0]}"; git push origin feat',
  'diff <(sort a) <(sort b); git push origin feat',
  'while read -r f; do echo "$f"; done < <(git ls-files); git push origin feat',
  'source ~/.nvm/nvm.sh && nvm use && git push origin feat',
  'VERSION=$(node -p "require(\'./package.json\').version"); echo "v${VERSION:-none}" "${#arr[@]}"; git push origin feat',
  'git fetch origin && git merge origin/dev && git push origin feat',
  'gh api "repos/$OWNER/$REPO/pulls/7/comments" --jq \'.[].body\'; git push origin feat',
  'GIT=git; $GIT push origin feat',
  '${EDITOR:-true} notes; git push origin feat',
  '! grep -q TODO src && git push origin feat',
  'until curl -sf "$URL"; do sleep 1; done; git push origin feat',
  'echo "merge: $((10#$a + 1))"; git push origin feat',
  '( cd site && npm ci ) && git push origin feat',
  "python3 - <<'PY'\nprint(\"merge\", \"$x\")\nPY\ngit push origin feat",
]);

/** Tests and sums a line may open with. Each is paired as a condition too. */
const CONDITIONS = [
  '[[ -n "$A" ]]',
  '[[ -f a && -f b ]]',
  '[[ -n "$A" || ( -n "$B" && ! -d c ) ]]',
  '[[ a =~ (b|c) ]]',
  '! [[ $A < $B ]]',
  '[ -f a ]',
  '(( 1 > 0 ))',
  'case x in x) true ;; esac',
  'x=(a "b)" c)',
];

/** `command`, then `then`, in each way that a line puts 1 command after another. */
function after(command, then) {
  // Nothing can follow a comment or the end of a heredoc on its own line.
  const open = !/(^|\s)#[^'"\n]*$/.test(command) && !(/<</.test(command) && /\n\w+$/.test(command));
  return [
    `${command}\n${then}`,
    `if true; then ${command}\n${then}\nfi`,
    ...(open ? [`${command}; ${then}`, `${command} && ${then}`, `if true; then ${command}; ${then}; fi`] : []),
  ];
}

/** What the hook refuses each command with, or null. All in 1 process, since there are thousands. */
function judge(commands) {
  const script = `
    import { decide } from ${JSON.stringify(new URL('../dist/guard.js', import.meta.url).href)};
    let input = '';
    for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk;
    console.log(JSON.stringify(JSON.parse(input).map((command) => {
      try {
        decide(JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: process.cwd() }));
        return null;
      } catch (e) {
        return e.message;
      }
    })));`;
  const options = { cwd: on.repo, env: on.env, input: JSON.stringify(commands), encoding: 'utf8', maxBuffer: 1 << 26 };
  const r = spawnSync('node', ['--input-type=module', '-e', script], options);
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(r.stdout);
}

describe('a merge or a push beside anything a day holds', () => {
  vi.setConfig({ testTimeout: 900_000 });
  const all = () => [...new Set(DAY)].map((c) => fill(c, on));
  /** The pairs that weren't refused for what they should be. */
  const missed = (pairs) => {
    const said = judge(pairs.map((p) => p[0]));
    return pairs.flatMap(([command, why], i) => (why.test(said[i] ?? '') ? [] : [`${JSON.stringify(command)} -> ${said[i]}`]));
  };
  const lands = [['git push origin dev', /moves dev|can't tell what runs/], ['gh pr merge 7', /land 7|can't tell what runs/]];

  test('every everyday command passes alone', () => {
    const commands = [...all(), ...CONDITIONS];
    const said = judge(commands);
    expect(commands.flatMap((c, i) => (said[i] === null ? [] : [`${JSON.stringify(c)} -> ${said[i]}`]))).toEqual([]);
  });

  test.each(lands)('%s is refused after each of them', (then, why) => {
    expect(missed(all().flatMap((c) => after(c, then).map((p) => [p, why])))).toEqual([]);
  });

  test.each(lands)('%s is refused after, and under, each test or sum', (then, why) => {
    const under = (c) => [...after(c, then), `${c} || ${then}`, `if ${c}; then ${then}; fi`, `while ${c}; do ${then}; done`];
    expect(missed(CONDITIONS.flatMap((c) => under(c).map((p) => [p, why])))).toEqual([]);
  });

  // Whatever the reader steps over, what runs inside it is read.
  test.each(['git push origin dev', 'gh pr merge 7'])('%s is refused inside anything', (then) => {
    const inside = [
      `[[ -n "$(${then})" ]]`,
      `[[ -n x && $(${then}) ]]`,
      `echo $(( $(${then}; echo 1) + 1 ))`,
      `(( $(${then}; echo 1) ))`,
      `x=( a $(${then}) )`,
      `x=( <(${then}) )`,
      `case $(${then}) in a) ;; esac`,
      `case x in $(${then})) ;; esac`,
      `echo "$(case x in x) ${then};; esac)"`,
      `echo "$([[ -n x ]] && ${then})"`,
      `echo "\${x:-$(${then})}"`,
      `echo \${x:-\${y:-\`${then}\`}}`,
      `diff <(${then}) /dev/null`,
      `tee >(${then}) < a`,
      `cat <<EOF\n$(${then})\nEOF`,
      `cat <<EOF > notes\nsee \`${then}\`\nEOF`,
    ];
    const why = then.startsWith('git') ? /moves dev/ : /land 7/;
    expect(missed(inside.map((c) => [c, why]))).toEqual([]);
  });

  test.each([
    '[[ -n $a\ngit push origin feat # ]]',
    'x=( a b\ngit push origin feat',
    'case x in git push origin feat # esac',
  ])('is refused where what is stepped over never ends: %j', (command) => {
    refuses(on, command, "can't tell where");
    passes(off, command);
  });
});
