// Claude Code's PreToolUse event: in a switched-on repository, merges and pushes to the landing
// branch go through `clud-bug land`. Exit 2 refuses; anything it can't work out refuses too.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { SETTINGS_PATH, switchedOn } from './repo.js';
import { commands, program, type Word } from './shell.js';

class Refused extends Error {}
/** GitHub gave no answer. */
class Unasked extends Refused {}
const refuseMerge = (number?: string) => new Refused(`use \`clud-bug land ${number ?? '<number>'}\``);
const spellOut = (what: string) => new Refused(`can't tell ${what}; write it out, without a variable`);
const literal = (text: string): Word => ({ text, dynamic: false });

/** Git's answer, or null when it says no. A git that doesn't answer is a crash, not a no. */
function ask(dir: string, ...args: string[]): string | null {
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete env[k];
  const r = spawnSync('git', ['-C', dir, ...args], { env, encoding: 'utf8', timeout: 15_000 });
  if (r.error) throw r.error;
  return r.status === 0 ? r.stdout.trim() : null;
}

const landingIn = (dir: string) => (ask(dir, 'rev-parse', '--git-dir') === null ? [] : switchedOn(dir).map((s) => s.lands));

/** `owner/name`, from a remote's address or from what was given to `-R`. */
const slug = (address: string) =>
  /([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(address.replace(/\/pull\/\d+.*$/, ''))?.[1]?.toLowerCase() ?? null;

/** When the questions for 1 command have to be over. The hook has 30 seconds in all, and git needs some of them. */
let askUntil = 0;

/** The settings file on GitHub, null when there is none. */
function onGitHub(repo: string, branch: string | null): Record<string, unknown> | null {
  const path = `repos/${repo}/contents/${SETTINGS_PATH}${branch ? `?ref=${branch}` : ''}`;
  const left = askUntil - Date.now();
  const r = left > 0 ? spawnSync('gh', ['api', path, '-H', 'Accept: application/vnd.github.raw+json'], { encoding: 'utf8', timeout: left }) : null;
  if (r?.status !== 0) {
    if (r?.stderr?.includes('HTTP 404')) return null;
    throw new Unasked(`can't ask GitHub whether ${repo} is switched on (${r?.stderr?.trim() || r?.error?.message || 'no time left'})`);
  }
  try {
    const file = JSON.parse(r.stdout);
    if (file && typeof file === 'object' && !Array.isArray(file)) return file;
  } catch {
    // Judged below.
  }
  if (!r.stdout.includes('since')) return null;
  throw new Refused(`can't tell whether ${repo} is switched on: ${SETTINGS_PATH} on ${branch ?? 'its default branch'} is not a JSON object`);
}

function landsAtGitHub(repo: string, branch: string): boolean {
  const file = onGitHub(repo, branch);
  return !!file?.['since'] && (file['lands'] ?? 'dev') === branch;
}

/** Looks at `dev`, and at the branch the default branch's settings name. */
function switchedOnAtGitHub(repo: string): boolean {
  const named = onGitHub(repo, null)?.['lands'];
  return [...new Set(['dev', typeof named === 'string' ? named : 'dev'])].some((branch) => landsAtGitHub(repo, branch));
}

const originOf = (dir: string) => ask(dir, 'remote', 'get-url', 'origin');

/** GitHub's answer about a clone where nothing says switched on. When it can't be asked, nothing does. */
function saysSo(answer: () => boolean): boolean {
  try {
    return answer();
  } catch (e) {
    if (e instanceof Unasked) return false;
    throw e;
  }
}

/** Whether merges in `dir` go through `land`. A clone that hasn't fetched since the switch-on can't say, so GitHub does. */
function guardsMerges(dir: string): boolean {
  if (landingIn(dir).length) return true;
  const repo = slug(originOf(dir) ?? '');
  return !!repo && saysSo(() => switchedOnAtGitHub(repo));
}

/** The same for a push to `dev`. Where GitHub isn't the host, or can't be asked, nothing says so. */
function guardsDev(dir: string): boolean {
  const address = originOf(dir) ?? '';
  // The host, by its own name or by one in the ssh settings, such as `github-work`.
  if (!/^(\w+:\/\/)?([^@/]*@)?[^/:]*github[^/:]*[/:]/i.test(address)) return false;
  return saysSo(() => landsAtGitHub(slug(address)!, 'dev'));
}

/** A folder that isn't there yet is judged by the repository the line started in. */
const there = (line: Line, dir: string) => (existsSync(dir) ? dir : line.start);

/** Refuses a merge in `other` (as `-R` names it), or else in the repository the line is in. */
function merge(line: Line, other: Word | null, number?: string): void {
  const dir = line.dir === null ? null : there(line, line.dir);
  if (other) {
    const wanted = other.dynamic ? null : slug(other.text);
    if (!wanted) throw spellOut('which repository is merged');
    const origin = dir === null ? null : originOf(dir);
    if (!origin || slug(origin) !== wanted) {
      if (switchedOnAtGitHub(wanted)) throw refuseMerge(number);
      return;
    }
  }
  if (guardsMerges(dir ?? line.start)) throw dir === null ? spellOut('which folder this runs in') : refuseMerge(number);
}

interface Line {
  /** The folder the line starts in. */
  start: string;
  /** Null once a `cd` goes somewhere that can't be known. */
  dir: string | null;
  /** Where `cd -` goes back to, and what `popd` returns to. */
  previous: string | null;
  stack: (string | null)[];
  /** What `export` has set of the variables git and gh read. */
  env: Map<string, Word>;
  /** The branch `git checkout -` goes back to, by folder. */
  left: Map<string, string | null>;
  /** The branch an earlier `checkout` in the same line moved to, by folder. */
  branch: Map<string, string | null>;
  /** The variables set earlier in the same line. Null is one whose value can't be known. */
  vars: Map<string, string | null>;
  /** The arrays set earlier in the same line, by their elements. Null is one that can't be known. */
  arrays: Map<string, Word[] | null>;
  /** Whether the line says push or merge anywhere. */
  acts: boolean;
}

const startingVars = () => new Map<string, string | null>([['HOME', homedir()]]);

/**
 * `word` with the variables the line set to plain text filled in. A value with a space would not reach a
 * program as 1 word, so it is left, unless `whole`: the text is wanted as a script or a query.
 */
function fill(word: Word, line: Line, whole = false): Word {
  if (!word.dynamic || !word.text.includes('$')) return word;
  let dynamic = false;
  const text = word.text.replace(/\$(?:\{(\w+)\}|(\w+)|(\(toplevel\)))|\$/g, (all, braced, bare, top) => {
    const set = top ? null : line.vars.get(braced ?? bare);
    const value = top ? line.dir && existsSync(line.dir) && ask(line.dir, 'rev-parse', '--show-toplevel') : set && (whole || /^\S+$/.test(set)) ? set : null;
    dynamic ||= !value;
    return value || all;
  });
  return { text, dynamic };
}

/** A second, different value leaves it unknown: which of them holds may depend on an `if` or an `||`. */
const assign = (vars: Line['vars'], name: string, value: string | null) => vars.set(name, vars.has(name) && vars.get(name) !== value ? null : value);

/** The name in a word that is all 1 variable: `$A`, `${A}`, or `${A[@]}`, the last marked as `all`. */
function variable(word: Word | undefined): { name: string; all: boolean } | null {
  const m = word?.dynamic ? /^\$(?:(\w+)|\{(\w+)(\[[@*]\])?\})$/.exec(word.text) : null;
  return m ? { name: m[1] ?? m[2]!, all: !!m[3] } : null;
}

/** `word` as its elements, when it is all of an array the line set. */
function spread(word: Word, line: Line): Word[] {
  const v = variable(word);
  return (v?.all && line.arrays.get(v.name)) || [word];
}

/** Notes what `NAME=( ... )` and `NAME+=( ... )` hold. */
function keep(line: Line, word: Word): void {
  const [, name, more] = /^(\w+)(\+?)=$/.exec(word.text) ?? [];
  if (!name) return;
  const before = line.arrays.get(name);
  const items = word.list!.flatMap((w) => spread(fill(w, line), line));
  if (more) line.arrays.set(name, before === null ? null : [...(before ?? []), ...items]);
  // As with a variable: 2 different ones leave it unknown.
  else line.arrays.set(name, before === null || (before?.length && !isDeepStrictEqual(before, items)) ? null : items);
}

/** Notes what a command does to the line's variables. */
function track(vars: Line['vars'], head: Word | undefined, args: Word[], set: Word[]): void {
  const name = head?.text ?? '';
  // `NAME=value` in front of a program is for that program only.
  const assigned = !head ? set : /^(export|declare|typeset|local|readonly)$/.test(name) ? args : [];
  for (const word of assigned) {
    const [, to, value] = /^(\w+)=([\s\S]*)$/.exec(word.text) ?? [];
    if (to) assign(vars, to, word.dynamic ? null : value!);
  }
  const changed = /^(\w+)(\+=|\[)/.exec(name)?.[1];
  if (changed) vars.set(changed, null);
  if (/^(read|unset|for|select|printf|getopts|mapfile|readarray)$/.test(name)) {
    for (const a of args) if (/^\w+$/.test(a.text)) vars.set(a.text, null);
  } else if (name === 'source' || name === '.') {
    for (const key of vars.keys()) vars.set(key, null);
  }
}

const path = (from: string | null, to: Word) =>
  to.dynamic || (from === null && !to.text.startsWith('/')) ? null : resolve(from ?? '/', to.text.replace(/^~(?=\/|$)/, homedir()));

/** The branch `dir` is on by now in the line: null when it is detached, or can't be known. */
const branchIn = (line: Line, dir: string) =>
  line.branch.has(dir) ? line.branch.get(dir)! : existsSync(dir) ? ask(dir, 'symbolic-ref', '--short', '-q', 'HEAD') : null;

// What `git push` takes. The first list's flags take a value, joined with `=` or as the next word.
const VALUED = ['push-option', 'receive-pack', 'exec', 'recurse-submodules', 'repo'];
const PLAIN = [
  'all', 'atomic', 'branches', 'delete', 'dry-run', 'follow-tags', 'force', 'force-if-includes', 'force-with-lease', 'ipv4', 'ipv6',
  'mirror', 'porcelain', 'progress', 'prune', 'quiet', 'set-upstream', 'signed', 'tags', 'thin', 'verbose', 'verify',
];
const LONG = [...VALUED, ...PLAIN].flatMap((f) => [f, `no-${f}`]);
const SHORT: Record<string, string> = { d: 'delete', n: 'dry-run', o: 'push-option' };

/** The flags of a push by their long names, and the other words. As git does: short ones may run together, and a long one may be cut short. */
function pushFlags(args: Word[]): { flags: Set<string>; rest: Word[] } {
  const flags = new Set<string>();
  const rest: Word[] = [];
  for (let i = 0; i < args.length; i++) {
    const { text } = args[i]!;
    if (text === '--') {
      rest.push(...args.slice(i + 1));
      break;
    }
    if (text.startsWith('--')) {
      const [given, value] = text.slice(2).split('=');
      const like = LONG.filter((f) => f.startsWith(given!));
      const name = like.includes(given!) ? given! : like.length === 1 ? like[0]! : '';
      if (name.startsWith('no-')) flags.delete(name.slice(3));
      else flags.add(name);
      if (!VALUED.includes(name) || value !== undefined) continue;
      i++;
      if (name === 'repo') rest.unshift(args[i] ?? literal('origin'));
    } else if (/^-./.test(text)) {
      const [run, value] = text.slice(1).split(/(?<=^[^o]*o)/);
      // What a variable adds isn't known.
      for (const letter of run!.split(/[$`]/)[0]!) flags.add(SHORT[letter] ?? letter);
      // `-o` takes the rest of the word, or else the next one.
      if (run!.endsWith('o') && !value) i++;
    } else rest.push(args[i]!);
  }
  return { flags, rest };
}

function push(line: Line, dir: string | null, args: Word[]): void {
  const { flags, rest } = pushFlags(args);
  if (flags.has('dry-run')) return;
  if (dir === null) {
    if (landingIn(line.start).length) throw spellOut('which folder this pushes from');
    return;
  }
  const current = branchIn(line, dir);
  // Whether this push can't say which branch it is on: not merely detached.
  const unsure = current === null && (line.branch.has(dir) || !existsSync(dir));
  dir = there(line, dir);
  const known = landingIn(dir);
  // Where nothing here says switched on, only a push to `dev` matters, and GitHub is asked about that one.
  const landing = known.length ? known : ['dev'];
  const unclear = (what: string) => {
    if (known.length) throw spellOut(what);
  };
  const moves = () => {
    if (known.length || guardsDev(dir)) throw new Refused(`this push moves ${landing.join(' or ')}; use \`clud-bug land <number>\``);
  };
  /** Every branch here at once, `dev` too if there is one. */
  const movesAll = () => {
    if (known.length || ask(dir, 'rev-parse', '--verify', '-q', 'refs/heads/dev') !== null) moves();
  };

  const [given, ...specs] = rest;
  if (given?.dynamic) return unclear('where this pushes to');
  const remote = given?.text ?? (current && ask(dir, 'config', `branch.${current}.pushRemote`)) ?? ask(dir, 'config', 'remote.pushDefault') ?? 'origin';
  // Another repository's branch of the same name is not the landing branch.
  const url = (name: string) => ask(dir, 'remote', 'get-url', '--push', name) ?? name;
  // The same owner and name is the same repository, however the address is written.
  const same = (a: string, b: string) => a === b || (slug(a) !== null && slug(a) === slug(b));
  if (remote !== 'origin' && !same(url(remote), url('origin'))) return;

  // A mirror also deletes what isn't here, and so does --prune with every branch.
  if (flags.has('mirror') || ask(dir, 'config', '--type=bool', '--get', `remote.${remote}.mirror`) === 'true') return moves();
  const everyBranch = flags.has('prune') ? moves : movesAll;
  if (flags.has('all') || flags.has('branches')) return everyBranch();

  const how = ask(dir, 'config', 'push.default');
  /** Where git sends a branch named with no colon: as `remote.<name>.push` says, or else, by that setting, upstream. */
  const sentTo = (name: string): string => {
    const ref = `refs/heads/${name.replace(/^(refs\/)?heads\//, '')}`;
    // Anything but a branch by its name goes to one of its own name. So do HEAD and `+name`, which never get here.
    if (ask(dir, 'rev-parse', '--verify', '-q', ref) === null) return name;
    for (const spec of ask(dir, 'config', '--get-all', `remote.${remote}.push`)?.split('\n') ?? []) {
      const [source, to] = spec.replace(/^\+/, '').split(':');
      const [start, end] = source!.split('*');
      if (!to) continue;
      if (ref === source) return to;
      if (end !== undefined && ref.length >= start!.length + end.length && ref.startsWith(start!) && ref.endsWith(end)) {
        return to.replace('*', () => ref.slice(start!.length, ref.length - end.length));
      }
    }
    if (how !== 'upstream' && how !== 'tracking') return name;
    // With 2 of them, or no remote, git goes by the name.
    const branch = `branch.${ref.slice('refs/heads/'.length)}`;
    const upstream = ask(dir, 'config', `${branch}.remote`) && ask(dir, 'config', '--get-all', `${branch}.merge`);
    return upstream && !upstream.includes('\n') ? upstream : name;
  };

  let wanted = specs;
  // A delete goes by the name as written.
  let named = !flags.has('delete');
  if (!wanted.length) {
    if (flags.has('tags')) return;
    const configured = ask(dir, 'config', '--get-all', `remote.${remote}.push`);
    if (configured) {
      wanted = configured.split('\n').map(literal);
      named = false;
    } else if (how === 'matching') return everyBranch();
    else if (how === 'nothing') return;
    else {
      if (unsure) return unclear('which branch this pushes');
      wanted = current ? [literal(current)] : [];
    }
  }
  for (let i = 0; i < wanted.length; i++) {
    const spec = wanted[i]!;
    if (spec.text === 'tag') {
      i++;
      continue;
    }
    const text = spec.text.replace(/^\+/, '');
    if (text === ':') {
      everyBranch();
      continue;
    }
    const colon = text.indexOf(':');
    let to = colon < 0 ? text : text.slice(colon + 1);
    // A variable before the colon still leaves the branch written out.
    if (spec.dynamic && (colon < 0 || /[${]/.test(to))) {
      unclear('which branch this pushes to');
      continue;
    }
    if (to === 'HEAD' || to === '@') {
      if (current === null) {
        unclear('which branch this pushes to');
        continue;
      }
      to = current;
    } else if (colon < 0 && named && text === spec.text) to = sentTo(text);
    to = to.replace(/^(refs\/)?heads\//, '');
    const pattern = new RegExp(`^${to.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
    if (landing.some((branch) => pattern.test(branch))) moves();
  }
}

/** Notes where `git checkout` or `git switch` moves the folder. */
function checkout(line: Line, dir: string, rest: Word[]): void {
  if (rest.some((w) => w.text === '--')) return;
  const created = rest.findIndex((w) => ['-b', '-B', '-c', '-C'].includes(w.text));
  let to = created < 0 ? rest.find((w) => w.text === '-' || !w.text.startsWith('-')) : rest[created + 1];
  if (!to) return;
  const repo = there(line, dir);
  const known = (ref: string) => ask(repo, 'rev-parse', '--verify', '-q', ref) !== null;
  const current = branchIn(line, dir);
  let branch: string | null = to.dynamic ? null : to.text;
  if (to.text === '-') branch = line.left.has(dir) ? line.left.get(dir)! : ask(repo, 'rev-parse', '--abbrev-ref', '@{-1}');
  else if (created < 0 && rest.some((w) => /^(-t$|--track)/.test(w.text))) branch = branch?.replace(/^(refs\/remotes\/)?[^/]+\//, '') ?? null;
  // `git checkout <file>` moves nowhere.
  else if (created < 0 && branch && !known(`refs/heads/${branch}`) && !known(`refs/remotes/origin/${branch}`)) return;
  line.left.set(dir, current);
  line.branch.set(dir, branch || null);
}

/** `git worktree add` says what the new folder will be on. */
function worktree(line: Line, dir: string, args: Word[]): void {
  let created: Word | undefined;
  const rest: Word[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i]!.text === '-b' || args[i]!.text === '-B') created = args[++i];
    else if (!args[i]!.text.startsWith('-')) rest.push(args[i]!);
  }
  const [to, what] = rest;
  const at = to && path(dir, to);
  if (!at) return;
  const local = (name: string) => ask(there(line, dir), 'rev-parse', '--verify', '-q', `refs/heads/${name}`) !== null;
  const given = created ?? what;
  const detached = args.some((w) => w.text === '--detach') || given?.dynamic || (!created && what && !local(what.text));
  line.branch.set(at, detached ? null : (given?.text ?? basename(at)));
}

function git(line: Line, args: Word[], gitDir: Word | undefined): void {
  let dir = gitDir ? path(line.dir, gitDir) : line.dir;
  let i = 0;
  for (; i < args.length && args[i]!.text.startsWith('-'); i++) {
    const flag = args[i]!.text;
    const joined = /^--git-dir=(.*)$/.exec(flag);
    if (flag === '-C' || flag === '--git-dir') dir = path(dir, args[++i] ?? { text: '', dynamic: true });
    else if (joined) dir = path(dir, { text: joined[1]!, dynamic: args[i]!.dynamic });
    else if (['-c', '--work-tree', '--namespace'].includes(flag)) i++;
  }
  const sub = args[i]?.text;
  const rest = args.slice(i + 1);
  // A variable set to nothing is no argument, and an array the line set is its elements.
  const set = (w: Word) => {
    const v = variable(w);
    return v && line.vars.get(v.name)?.trim() === '' ? [] : spread(w, line);
  };
  if (sub === 'push') push(line, dir, rest.flatMap(set));
  else if (dir === null) return;
  else if (sub === 'checkout' || sub === 'switch') checkout(line, dir, rest);
  else if (sub === 'worktree' && rest[0]?.text === 'add') worktree(line, dir, rest.slice(1));
}

/**
 * A GraphQL query that isn't all known, yet shows what it does: a read, or a mutation whose field is
 * written out.
 */
const showsItself = (query: string) => /^\s*(query\b|\{|mutation\b[^{]*\{\s*(\w+\s*:\s*)?[A-Za-z_]\w*\s*[({])/.test(query);

function gh(line: Line, args: Word[], repoFromEnv: Word | null): void {
  let other = repoFromEnv;
  const rest: Word[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const joined = /^(?:--repo=|-R=?)(.+)$/.exec(a.text);
    if (a.text === '-R' || a.text === '--repo') other = args[++i] ?? null;
    else if (joined) other = { text: joined[1]!, dynamic: a.dynamic };
    else rest.push(a);
  }
  const words = rest.map((w) => w.text);
  if (words.includes('--help')) return;
  if (words[0] === 'pr' && words[1] === 'merge') {
    if (words.includes('--disable-auto')) return;
    const target = words.slice(2).find((w) => /^\d+$|\/pull\/\d+/.test(w));
    if (target?.includes('/pull/')) other = literal(target);
    merge(line, other, /\d+$/.exec(target ?? '')?.[0]);
  } else if (words[0] === 'api') {
    const endpoint = rest.map((w) => w.text.split('?')[0]!).find((w) => /(^|\/)(pulls\/[^/]+\/merge|merges)$|^graphql$/.test(w));
    if (!endpoint) return;
    if (endpoint === 'graphql') {
      const sent = rest.map((w) => fill(w, line, true));
      // A query from a file, or from a variable set elsewhere, can't be read here, so it may be a merge.
      const mayMerge = sent.some((w) => {
        if (/^(--field=|-F)?query=@|^--input/.test(w.text)) return true;
        const query = /^(?:--field=|--raw-field=|-[fF])?query=([\s\S]*)$/.exec(w.text)?.[1];
        if (query === undefined) return false;
        // What a query quotes is text, not a call.
        const calls = query.replace(/"""[\s\S]*?"""|"(\\[\s\S]|[^"\\])*"/g, '""');
        return /mergePullRequest|enablePullRequestAutoMerge|mergeBranch/.test(calls) || (w.dynamic && !showsItself(query));
      });
      if (mayMerge) merge(line, other);
      return;
    }
    const method = /(?:^| )(?:-X ?|--method[ =])(\w+)/.exec(words.join(' '))?.[1]?.toUpperCase();
    // Without a method, gh sends GET unless there is something to send.
    const sends = words.some((w) => /^(-f|-F|--field|--raw-field|--input)/.test(w));
    if (method === 'GET' || (!method && !sends)) return;
    const named = /repos\/([^/]+\/[^/]+)\//.exec(endpoint)?.[1];
    const elsewhere = named && named !== '{owner}/{repo}' && named !== ':owner/:repo' ? { text: named, dynamic: named.includes('$') } : other;
    merge(line, elsewhere, /pulls\/(\d+)\//.exec(endpoint)?.[1]);
  }
}

function run(line: Line, source: string): void {
  // What a subshell changes of these ends with it.
  const outside: Pick<Line, 'dir' | 'previous' | 'stack' | 'env' | 'vars' | 'arrays'>[] = [];
  for (const words of commands(source)) {
    if (words === '(') {
      outside.push({ dir: line.dir, previous: line.previous, stack: [...line.stack], env: new Map(line.env), vars: new Map(line.vars), arrays: new Map(line.arrays) });
      continue;
    }
    if (words === ')') {
      Object.assign(line, outside.pop());
      continue;
    }
    if (words === '?') {
      if (line.acts && landingIn(there(line, line.dir ?? line.start)).length) throw new Refused("can't tell where a `[[`, an array, or a `case` pattern ends; write it out");
      continue;
    }
    let filled = words.map((w) => fill(w, line));
    let { head, args, set } = program(filled);
    // A program that is all 1 variable: what the line put in it, split into words as the shell would.
    // The count stops an array that holds itself.
    for (let n = 0, v; (v = variable(head)); n++) {
      const value = line.vars.get(v.name);
      const parts = n > 50 ? null : v.all ? line.arrays.get(v.name) : value?.split(/\s+/).filter(Boolean).map(literal);
      if (!parts) {
        if (line.acts && landingIn(there(line, line.dir ?? line.start)).length) throw spellOut('what runs');
        break;
      }
      const at = filled.indexOf(head!);
      filled = [...filled.slice(0, at), ...parts, ...filled.slice(at + 1)];
      ({ head, args, set } = program(filled));
    }
    for (const word of words) if (word.list) keep(line, word);
    if (head && /^(read|unset|mapfile|readarray)$/.test(head.text)) for (const a of args) line.arrays.set(a.text, null);
    track(line.vars, head, args, set);
    if (!head) continue;
    const name = basename(head.text);
    /** `NAME=value` in front of this command, or one exported earlier. */
    const env = (key: string): Word | undefined => {
      const own = set.find((w) => w.text.startsWith(`${key}=`));
      return own ? { text: own.text.slice(key.length + 1), dynamic: own.dynamic } : line.env.get(key);
    };
    if (name === 'export') {
      for (const a of args) {
        const [, key, value] = /^(GH_REPO|GIT_DIR)=(.*)$/.exec(a.text) ?? [];
        if (key) line.env.set(key, { text: value!, dynamic: a.dynamic });
      }
    } else if (name === 'cd' || name === 'pushd') {
      const to = args.find((a) => !a.text.startsWith('-') || a.text === '-');
      if (name === 'pushd') line.stack.push(line.dir);
      const next = !to ? homedir() : to.text === '-' ? line.previous : path(line.dir, to);
      line.previous = line.dir;
      line.dir = next;
    } else if (name === 'popd') {
      line.previous = line.dir;
      line.dir = line.stack.pop() ?? null;
    } else if (/^(ba|z|da)?sh$/.test(name)) {
      const c = args.findIndex((a) => /^-[a-z]*c$/.test(a.text));
      // Another shell doesn't have this one's variables, and its `cd` ends with it.
      if (c >= 0 && args[c + 1]) run({ ...line, stack: [...line.stack], env: new Map(line.env), vars: startingVars(), arrays: new Map() }, fill(args[c + 1]!, line, true).text);
    } else if (name === 'eval') run(line, args.map((a) => fill(a, line, true).text).join(' '));
    else if (name === 'git') git(line, args, env('GIT_DIR'));
    else if (name === 'gh') gh(line, args, env('GH_REPO') ?? (process.env['GH_REPO'] ? literal(process.env['GH_REPO']) : null));
  }
}

/** Throws what refuses the event. Exported so that a test can put many commands through 1 process. */
export function decide(input: string): void {
  askUntil = Date.now() + 12_000;
  const event = JSON.parse(input);
  const dir = String(event.cwd);
  const acts = /\b(push|merge)\b|mergePullRequest|mergeBranch|AutoMerge/i.test(String(event.tool_input?.command));
  const line: Line = { start: dir, dir, previous: null, stack: [], env: new Map(), left: new Map(), branch: new Map(), vars: startingVars(), arrays: new Map(), acts };
  if (/merge_pull_request/.test(String(event.tool_name))) {
    const { owner, repo, pullNumber, pull_number } = event.tool_input ?? {};
    const number = pullNumber ?? pull_number;
    merge(line, owner && repo ? literal(`${owner}/${repo}`) : null, number === undefined ? undefined : String(number));
  } else if (typeof event.tool_input?.command === 'string') {
    run(line, event.tool_input.command);
  }
}

/** The exit status: 0 lets the command through in silence, 2 refuses it. */
export async function beforeCommand(): Promise<number> {
  try {
    let input = '';
    for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk;
    // Most commands mention none of these, and cost nothing more.
    if (!/push|merge|graphql/i.test(input)) return 0;
    decide(input);
    return 0;
  } catch (e) {
    const why = e instanceof Refused ? e.message : `the check crashed (${(e as Error).message}), so the command is refused`;
    process.stderr.write(`clud-bug: ${why}\n`);
    return 2;
  }
}
