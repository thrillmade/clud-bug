// The blocking findings read out of refused answers, however they are broken.

import { expect, test } from 'vitest';
import { findingsIn } from '../dist/record.js';

const bug = { file: 'b.txt', line: 1, breaks: 'wrong total', sure: 'certain', blocks: true };
const nit = { ...bug, breaks: 'odd name', blocks: false };
const s = JSON.stringify;
const fence = (body) => `\`\`\`json\n${body}\n\`\`\``;
const answer = (...findings) => fence(s({ review: 'cb-000000-1', findings }));
const breaks = (text) => findingsIn(text).map((f) => f.breaks);
const UNREAD = /^clud-bug couldn't read/;

test.each([
  ['nests an empty object', answer({ ...bug, extra: {} })],
  ['nests objects deeper', answer({ ...bug, where: { at: { line: 2 }, also: [{}] } })],
  ['follows a quoted brace in prose', `The "{" case.\n${answer({ ...bug, extra: 1 })}`],
  ['holds braces in its strings', `The "{" case.\n${answer({ ...bug, sure: 'a } b { c' })}`],
  ['holds a fence in a string', answer({ ...bug, sure: '```json {"x": 1} ```' })],
  ['follows a brace nothing closes', `if (x) { then\n${answer(bug)}`],
  ['sits in an array inside an object', s({ outer: [{ list: [bug] }] })],
  ['is cut off after the finding', `{"findings": [${s(bug)}, {"file": "x`],
  ['is 2 reports joined', `${answer(bug)}\n\n${answer(bug)}`],
  ['says "TRUE"', s({ ...bug, blocks: 'TRUE' })],
])('a finding is read when the answer %s', (_, text) => {
  expect(breaks(text)).toEqual(['wrong total']);
});

test.each([
  ['a trailing comma in it', `{"file": "b.txt", "breaks": "wrong total", "blocks": true,}`],
  ['a raw line break in it', `{"file": "b.txt", "breaks": "wrong\ntotal", "blocks": true}`],
  ['an uppercase TRUE', `{"file": "b.txt", "breaks": "wrong total", "blocks": TRUE}`],
  ['single quotes', `{'file': 'b.txt', 'breaks': 'wrong total', 'blocks': True}`],
  ['no closing brace', `{"file": "b.txt", "breaks": "wrong total", "blocks": "true"`],
])('an answer is held whole when its finding has %s', (_, text) => {
  const found = breaks(answer(nit) + text);
  expect(found).toEqual([expect.stringMatching(UNREAD)]);
  expect(found[0]).toContain('wrong');
});

test('the one that can be read is read, and the rest is not lost', () => {
  const found = breaks(`${s(bug)} {"breaks": "lost order", "blocks": true,}`);
  expect(found).toEqual(['wrong total', expect.stringMatching(UNREAD)]);
  expect(found[1]).toContain('lost order');
});

test.each([
  ['a row about an earlier finding', s({ earlier: [{ n: 1, status: 'fixed', breaks: 'wrong total' }] })],
  ['the brief format, sent back', `{"findings": [{"file": "<path>", "breaks": "<what breaks>", "blocks": <true or false>}]}`],
  ['only small findings', answer(nit)],
  ['an object where "blocks" goes', s({ blocks: { toString: 1 } })],
])('no finding is made of %s', (_, text) => {
  expect(findingsIn(text)).toEqual([]);
});

test.each([
  ['with an extra key', answer({ ...bug, extra: 1 })],
  ['with a trailing comma', `{"breaks": "wrong total", "blocks": true,}`],
  ['with a raw line break', `{"breaks": "wrong\ntotal", "blocks": true}`],
])('a finding sent again in a readable answer stays 1: first %s', (_, text) => {
  const again = { ...bug, file: text.includes('file') ? 'b.txt' : '?', line: text.includes('file') ? 1 : null, breaks: text.includes('wrong\n') ? 'wrong\ntotal' : 'wrong total' };
  expect(findingsIn(text, [again])).toEqual([]);
});

test('another finding in a readable answer does not stand in for one that was not read', () => {
  expect(findingsIn(`{"breaks": "wrong total", "blocks": true,}`, [{ ...bug, breaks: 'total' }])).toHaveLength(1);
});

test.each([
  ['unclosed braces', '{'.repeat(5_000_000)],
  ['unclosed braces with keys', '{"a":'.repeat(1_000_000)],
  ['braces and quotes', '{"'.repeat(2_000_000)],
  ['escapes', '{"\\'.repeat(1_000_000)],
  ['deep nesting', '{"a":'.repeat(200_000) + '1' + '}'.repeat(200_000)],
  ['one long string', `{"${'a'.repeat(20_000_000)}`],
])('a very large text of %s is read quickly, and its finding is kept', (_, hostile) => {
  const from = Date.now();
  const found = findingsIn(`${hostile}\n${s(bug)}`);
  expect(found.length).toBeGreaterThan(0);
  expect(Date.now() - from).toBeLessThan(20_000);
});
