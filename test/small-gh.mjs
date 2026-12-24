// A stand-in `gh` for the small- tests. It reads GH_STATE and really merges into the bare origin.

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const state = JSON.parse(readFileSync(process.env.GH_STATE, 'utf8'));
const args = process.argv.slice(2);
state.calls.push(args);
const save = () => writeFileSync(process.env.GH_STATE, JSON.stringify(state));
const env = { ...process.env, GIT_AUTHOR_NAME: 'Gil', GIT_AUTHOR_EMAIL: 'g@example.com', GIT_COMMITTER_NAME: 'Gil', GIT_COMMITTER_EMAIL: 'g@example.com' };
const git = (repo, ...a) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8', env });
const out = (repo, ...a) => git(repo, ...a).stdout.trim();
const die = (message) => {
  save();
  process.stderr.write(`${message}\n`);
  process.exit(1);
};
if (state.down) die('gh: connection refused');

const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const find = (name) => Object.entries(state.prs).find(([n, p]) => n === name || p.head === name) ?? die('no pull request found');

if (args[0] === 'pr') {
  const [number, pr] = find(args[2]);
  const head = pr.oid ?? out(state.origin, 'rev-parse', `refs/heads/${pr.head}`);
  git(state.origin, 'update-ref', `refs/pull/${number}/head`, head);
  if (args[1] === 'view') {
    process.stdout.write(JSON.stringify({
      number: Number(number), state: pr.state ?? 'OPEN', baseRefName: pr.base, headRefOid: head,
      mergeCommit: pr.merged ? { oid: pr.merged } : null, statusCheckRollup: pr.checks ?? [],
    }));
  } else if (args[1] === 'merge') {
    if (pr.refuse) die(pr.refuse);
    if (flag('--match-head-commit') !== head) die('Head branch was modified');
    const base = out(state.origin, 'rev-parse', `refs/heads/${pr.base}`);
    const tree = out(state.origin, 'merge-tree', '--write-tree', base, head).split('\n')[0];
    const parents = args.includes('--merge') ? ['-p', base, '-p', head] : ['-p', base];
    if (flag('--body-file')) pr.body = readFileSync(flag('--body-file'), 'utf8');
    pr.merged = out(state.origin, 'commit-tree', tree, ...parents, '-m', flag('--subject') ?? `merge ${number}`);
    git(state.origin, 'update-ref', `refs/heads/${pr.base}`, pr.merged);
    Object.assign(pr, { state: 'MERGED', oid: head });
    if (pr.failAfter) die(pr.failAfter);
  }
} else if (args[0] === 'api') {
  const [, repo, path, ref] = /^repos\/([^/]+\/[^/]+)\/contents\/([^?]+)(?:\?ref=(.*))?$/.exec(args[1]) ?? die('unknown call');
  const bare = state.repos[repo] ?? die('gh: Not Found (HTTP 404)');
  const file = git(bare, 'show', `${ref ?? 'HEAD'}:${path}`);
  if (file.status !== 0) die('gh: Not Found (HTTP 404)');
  process.stdout.write(file.stdout);
}
save();
