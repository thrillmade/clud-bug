// Whether an agent wrote in the repository, from the tool calls in its transcript.
//
// While it reviews, only an edit tool counts: shell commands aren't judged. Between reviews it was
// asked for something else, so there anything but a reading tool counts.

import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { gitOut } from './repo.js';

export interface Call {
  name: string;
  input: Record<string, unknown>;
  cwd: string;
  reviewing: boolean;
}

const EDITS = /^(Edit|Write|MultiEdit|NotebookEdit)$/;
const READS = /^(Read|Grep|Glob|LS|NotebookRead|WebFetch|WebSearch|TodoWrite|ToolSearch|SendMessage|SubagentHandback|StructuredOutput|BashOutput)$/;

/** The real path, also of a file that isn't there yet. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return dirname(path) === path ? path : join(real(dirname(path)), basename(path));
  }
}

const within = (roots: string[], path: string) => roots.some((r) => path === r || path.startsWith(`${r}/`));

export function wroteIn(repo: string, calls: Call[]): boolean {
  if (calls.some((c) => !c.reviewing && !READS.test(c.name))) return true;
  const edits = calls.filter((c) => EDITS.test(c.name));
  if (!edits.length) return false;
  // The repository itself always counts; another of its worktrees doesn't under a temporary folder.
  const [main, ...others] = gitOut(repo, ['worktree', 'list', '--porcelain']).split('\n').flatMap((l) => (l.startsWith('worktree ') ? [real(l.slice(9))] : []));
  const temporary = [tmpdir(), '/tmp', '/private/tmp'].map(real);
  const counted = [main!, ...others.filter((w) => !within(temporary, w))];
  return edits.some((c) => within(counted, real(resolve(c.cwd, String(c.input['file_path'] ?? c.input['notebook_path'] ?? '')))));
}
