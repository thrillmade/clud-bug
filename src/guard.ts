// Claude Code's PreToolUse event: in a switched-on repository, merges and pushes to the landing
// branch go through `clud-bug land`. Exit 2 refuses; anything it can't work out refuses too.

import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, resolve } from 'node:path';
import { SETTINGS_PATH, switchedOn } from './repo.js';
import { commands, program, type Word } from './shell.js';

class Refused extends Error {}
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

/** The settings file on GitHub, null when there is none. */
function onGitHub(repo: string, branch: string | null): Record<string, unknown> | null {
  const path = `repos/${repo}/contents/${SETTINGS_PATH}${branch ? `?ref=${branch}` : ''}`;
  const r = spawnSync('gh', ['api', path, '-H', 'Accept: application/vnd.github.raw+json'], { encoding: 'utf8', timeout: 10_000 });
  if (r.status === 0) return JSON.parse(r.stdout);
  if (r.stderr?.includes('HTTP 404')) return null;
  throw new Refused(`can't ask GitHub whether ${repo} is switched on (${r.stderr?.trim() || r.error?.message})`);
}

/** Looks at `dev`, and at the branch the default branch's settings name. */
function switchedOnAtGitHub(repo: string): boolean {
  const named = onGitHub(repo, null)?.['lands'];
  return [...new Set(['dev', typeof named === 'string' ? named : 'dev'])].some((branch) => {
    const file = onGitHub(repo, branch);
    return !!file?.['since'] && (file['lands'] ?? 'dev') === branch;
  });
}

/** Refuses a merge in `other` (as `-R` names it), or else in the repository at `dir`. */
function merge(dir: string | null, other: Word | null, number?: string): void {
  if (other) {
    const wanted = other.dynamic ? null : slug(other.text);
    if (!wanted) throw spellOut('which repository is merged');
    const origin = dir === null ? null : ask(dir, 'remote', 'get-url', 'origin');
    if (!origin || slug(origin) !== wanted) {
      if (switchedOnAtGitHub(wanted)) throw refuseMerge(number);
      return;
    }
  }
  if (dir === null) throw spellOut('which folder this runs in');
  if (landingIn(dir).length) throw refuseMerge(number);
}

interface Line {
  /** Null once a `cd` goes somewhere that can't be known. */
  dir: string | null;
  /** The branch an earlier `checkout` in the same line moved to, by folder. */
  branch: Map<string, string | null>;
  /** The variables set earlier in the same line. Null is one whose value can't be known. */
  vars: Map<string, string | null>;
}

/** `word` with the variables the line set to plain text filled in. */
function fill(word: Word, vars: Line['vars']): Word {
  if (!word.dynamic) return word;
  let dynamic = false;
  const text = word.text.replace(/\$(?:\{(\w+)\}|(\w+))|\$/g, (all, braced, bare) => {
    const value = vars.get(braced ?? bare);
    dynamic ||= value == null;
    return value ?? all;
  });
  return { text, dynamic };
}

/** A second, different value leaves it unknown: which of them holds may depend on an `if` or an `||`. */
const assign = (vars: Line['vars'], name: string, value: string | null) => vars.set(name, vars.has(name) && vars.get(name) !== value ? null : value);

/** Notes what a command does to the line's variables. */
function track(vars: Line['vars'], head: Word | undefined, args: Word[], set: Word[]): void {
  const name = head?.text ?? '';
  // `NAME=value` in front of a program is for that program only.
  const assigned = !head ? set : /^(export|declare|typeset|local|readonly)$/.test(name) ? args : [];
  for (const word of assigned) {
    const [, to, value] = /^(\w+)=([\s\S]*)$/.exec(word.text) ?? [];
    // An empty value, or one with a space, would not reach the command as written.
    if (to) assign(vars, to, !word.dynamic && /^\S+$/.test(value!) ? value! : null);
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

function push(line: Line, dir: string | null, args: Word[]): void {
  const flags: string[] = [];
  const rest: Word[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (['-o', '--push-option', '--receive-pack', '--exec'].includes(a.text)) i++;
    else if (a.text === '--repo') rest.unshift(args[++i] ?? literal('origin'));
    else if (a.text.startsWith('-')) flags.push(a.text);
    else rest.push(a);
  }
  if (flags.includes('--dry-run') || flags.includes('-n')) return;
  if (dir === null) throw spellOut('which folder this pushes from');
  const landing = landingIn(dir);
  if (!landing.length) return;

  const current = line.branch.has(dir) ? line.branch.get(dir)! : ask(dir, 'symbolic-ref', '--short', '-q', 'HEAD');
  const [given, ...specs] = rest;
  if (given?.dynamic) throw spellOut('where this pushes to');
  const remote = given?.text ?? (current && ask(dir, 'config', `branch.${current}.pushRemote`)) ?? ask(dir, 'config', 'remote.pushDefault') ?? 'origin';
  // Another repository's branch of the same name is not the landing branch.
  const url = (name: string) => ask(dir, 'remote', 'get-url', '--push', name) ?? name;
  if (remote !== 'origin' && url(remote) !== url('origin')) return;

  const refused = () => new Refused(`this push moves ${landing.join(' or ')}; use \`clud-bug land <number>\``);
  if (flags.some((f) => f === '--all' || f === '--mirror' || f === '--branches')) throw refused();

  let wanted = specs;
  if (!wanted.length) {
    if (flags.includes('--tags')) return;
    const configured = ask(dir, 'config', '--get-all', `remote.${remote}.push`);
    const how = ask(dir, 'config', 'push.default');
    if (configured) wanted = configured.split('\n').map(literal);
    else if (how === 'matching') throw refused();
    else if (how === 'nothing') return;
    else {
      if (line.branch.has(dir) && current === null) throw spellOut('which branch this pushes');
      const upstream = how === 'upstream' || how === 'tracking' ? ask(dir, 'config', `branch.${current}.merge`) : null;
      wanted = current ? [literal(upstream ?? current)] : [];
    }
  }
  for (let i = 0; i < wanted.length; i++) {
    const spec = wanted[i]!;
    if (spec.text === 'tag') {
      i++;
      continue;
    }
    const text = spec.text.replace(/^\+/, '');
    if (text === ':') throw refused();
    const colon = text.indexOf(':');
    let to = colon < 0 ? text : text.slice(colon + 1);
    // A variable before the colon still leaves the branch written out.
    if (spec.dynamic && (colon < 0 || to.includes('$'))) throw spellOut('which branch this pushes to');
    if (to === 'HEAD' || to === '@') {
      if (current === null) throw spellOut('which branch this pushes to');
      to = current;
    }
    to = to.replace(/^(refs\/)?heads\//, '');
    const pattern = new RegExp(`^${to.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
    if (landing.some((branch) => pattern.test(branch))) throw refused();
  }
}

function git(line: Line, args: Word[]): void {
  let dir = line.dir;
  let i = 0;
  for (; i < args.length && args[i]!.text.startsWith('-'); i++) {
    const flag = args[i]!.text;
    if (flag === '-C') dir = path(dir, args[++i] ?? { text: '', dynamic: true });
    else if (['-c', '--git-dir', '--work-tree', '--namespace'].includes(flag)) i++;
  }
  const sub = args[i]?.text;
  const rest = args.slice(i + 1);
  if (sub === 'push') push(line, dir, rest);
  else if ((sub === 'checkout' || sub === 'switch') && dir !== null && !rest.some((w) => w.text === '--')) {
    const created = rest.findIndex((w) => ['-b', '-B', '-c', '-C'].includes(w.text));
    const to = created < 0 ? rest.find((w) => !w.text.startsWith('-')) : rest[created + 1];
    if (!to) return;
    const known = (ref: string) => ask(dir, 'rev-parse', '--verify', '-q', ref) !== null;
    if (to.dynamic) line.branch.set(dir, null);
    // `git checkout <file>` moves nowhere.
    else if (created >= 0 || known(`refs/heads/${to.text}`) || known(`refs/remotes/origin/${to.text}`)) line.branch.set(dir, to.text);
  }
}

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
    merge(line.dir, other, /\d+$/.exec(target ?? '')?.[0]);
  } else if (words[0] === 'api') {
    const endpoint = rest.find((w) => /(^|\/)(pulls\/[^/]+\/merge|merges)$|^graphql$/.test(w.text))?.text;
    if (!endpoint) return;
    if (endpoint === 'graphql') {
      if (words.some((w) => /mergePullRequest|enablePullRequestAutoMerge|mergeBranch/.test(w))) merge(line.dir, other);
      return;
    }
    const method = /(?:^| )(?:-X ?|--method[ =])(\w+)/.exec(words.join(' '))?.[1]?.toUpperCase();
    // Without a method, gh sends GET unless there is something to send.
    const sends = words.some((w) => /^(-f|-F|--field|--raw-field|--input)/.test(w));
    if (method === 'GET' || (!method && !sends)) return;
    const named = /repos\/([^/]+\/[^/]+)\//.exec(endpoint)?.[1];
    const elsewhere = named && named !== '{owner}/{repo}' ? { text: named, dynamic: named.includes('$') } : other;
    merge(line.dir, elsewhere, /pulls\/(\d+)\//.exec(endpoint)?.[1]);
  }
}

function run(line: Line, source: string): void {
  for (const words of commands(source)) {
    const { head, args, set } = program(words.map((w) => fill(w, line.vars)));
    track(line.vars, head, args, set);
    if (!head) continue;
    const own = set.find((w) => w.text.startsWith('GH_REPO='));
    const repo = own ? { text: own.text.slice(8), dynamic: own.dynamic } : process.env['GH_REPO'] ? literal(process.env['GH_REPO']) : null;
    const name = basename(head.text);
    if (name === 'cd' || name === 'pushd') {
      const to = args.find((a) => !a.text.startsWith('-') || a.text === '-');
      line.dir = !to ? homedir() : to.text === '-' ? null : path(line.dir, to);
    } else if (/^(ba|z|da)?sh$/.test(name)) {
      const c = args.findIndex((a) => /^-[a-z]*c$/.test(a.text));
      // Another shell doesn't have this one's variables.
      if (c >= 0 && args[c + 1]) run({ ...line, vars: new Map() }, args[c + 1]!.text);
    } else if (name === 'eval') run(line, args.map((a) => a.text).join(' '));
    else if (name === 'git') git(line, args);
    else if (name === 'gh') gh(line, args, repo);
  }
}

function decide(input: string): void {
  const event = JSON.parse(input);
  const dir = String(event.cwd);
  if (/merge_pull_request/.test(String(event.tool_name))) {
    const { owner, repo, pullNumber, pull_number } = event.tool_input ?? {};
    const number = pullNumber ?? pull_number;
    merge(dir, owner && repo ? literal(`${owner}/${repo}`) : null, number === undefined ? undefined : String(number));
  } else if (typeof event.tool_input?.command === 'string') {
    run({ dir, branch: new Map(), vars: new Map() }, event.tool_input.command);
  }
}

/** The exit status: 0 lets the command through in silence, 2 refuses it. */
export async function beforeCommand(): Promise<number> {
  try {
    let input = '';
    for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk;
    // Most commands mention neither, and cost nothing more.
    if (!/push|merge/i.test(input)) return 0;
    decide(input);
    return 0;
  } catch (e) {
    const why = e instanceof Refused ? e.message : `the check crashed (${(e as Error).message}), so the command is refused`;
    process.stderr.write(`clud-bug: ${why}\n`);
    return 2;
  }
}
