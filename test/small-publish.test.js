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
const promote = (tag) => spawnSync('bash', ['-e', '-c', script('Validate inputs')], { encoding: 'utf8', env: { PATH: process.env.PATH, VERSION: '2.0.0', DIST_TAG: tag } });

test.each(['next', ' next', 'next ', '\tnext\n', '\u00a0next'])('promote never moves %j', (tag) => {
  const r = promote(tag);
  expect(r.status, r.stdout).toBe(1);
  expect(r.stdout).toContain("'next' is never moved");
});

test.each(['latest', 'preview', 'next-major'])('promote may move %s', (tag) => {
  expect(promote(tag).status).toBe(0);
});
