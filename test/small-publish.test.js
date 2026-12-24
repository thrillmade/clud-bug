// The publish workflow's own guard, run as the script it holds.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const yml = readFileSync(new URL('../.github/workflows/npm-publish.yml', import.meta.url), 'utf8');
/** The `run: |` block of the step called `name`, without its indent. */
function script(name) {
  const [, indent, body] = /\n( +)run: \|\n((?:\1 .*\n| *\n)+)/.exec(yml.slice(yml.indexOf(`- name: ${name}\n`)));
  return body.split('\n').map((l) => l.slice(indent.length + 2)).join('\n');
}
// No PATH: the guard is the shell's own, so a missing tool can't let a name through.
const promote = (tag) => spawnSync('/bin/bash', ['-e', '-c', script('Validate inputs')], { encoding: 'utf8', env: { PATH: '', VERSION: '2.0.0', DIST_TAG: tag } });

test.each(['next', ' next', 'next ', '\tnext\n', '\u00a0next', '--tag=next', '-t', 'Next', 'latest\nnext', ''])('promote refuses %j', (tag) => {
  const r = promote(tag);
  expect(r.status, r.stdout).toBe(1);
  expect(r.stdout).toContain("'next' is never moved");
});

test.each(['latest', 'preview', 'next-major', 'v1.2'])('promote may move %s', (tag) => {
  expect(promote(tag).status).toBe(0);
});
