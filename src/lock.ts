// `clud-bug lock`: put the 2 hooks in Claude Code's managed settings, which only an admin can change.

import { spawnSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';

// The first command starts clud-bug only for an event that mentions push, merge, or graphql.
const BEFORE = `/bin/sh -c 'e=$(cat); case $e in *[Pp][Uu][Ss][Hh]*|*[Mm][Ee][Rr][Gg][Ee]*|*[Gg][Rr][Aa][Pp][Hh][Qq][Ll]*) ;; *) exit 0 ;; esac; printf %s "$e" | clud-bug hook before-command; s=$?; [ $s -eq 0 ] && exit 0; [ $s -eq 2 ] || echo "clud-bug: the check could not run (exit $s), so this command is refused" >&2; exit 2'`;

/** The 2 hooks. docs/review-record.md shows the same ones, to paste. */
export const HOOKS = {
  PreToolUse: [
    {
      matcher: 'Bash|Monitor|mcp__.*__merge_pull_request',
      hooks: [{ type: 'command', command: BEFORE, timeout: 30, onFailure: 'block' }],
    },
  ],
  SubagentStop: [{ hooks: [{ type: 'command', command: 'clud-bug hook agent-finished || true' }] }],
};
const FILE = JSON.stringify({ hooks: HOOKS }, null, 2) + '\n';
const GUIDE = 'https://github.com/thrillmade/clud-bug/blob/main/docs/review-record.md#hooks';

// All that runs as root. It is given the folder, the file's text, and the owner, so that no file a
// user could swap is read. The new file has a name Claude Code ignores until it is renamed into place.
const AS_ROOT = `set -eu
PATH=/usr/bin:/bin:/usr/sbin:/sbin
umask 022
drop=$1/managed-settings.d
for folder in "$1" "$drop"; do
  [ ! -L "$folder" ] || { echo "$folder is a link" >&2; exit 1; }
  mkdir -p "$folder"
  chown "$3" "$folder"
  chmod 755 "$folder"
done
[ ! -d "$drop/clud-bug.json" ] || { echo "$drop/clud-bug.json is a folder" >&2; exit 1; }
new=$(mktemp "$drop/.clud-bug.XXXXXX")
trap 'rm -f "$new"' EXIT
trap 'exit 1' HUP INT TERM
printf %s "$2" > "$new"
chown "$3" "$new"
chmod 644 "$new"
sync
mv -f "$new" "$drop/clud-bug.json"`;

/** What `lock` asks of the computer. Only the tests hand in another. */
export interface Machine {
  /** Claude Code's managed settings folder, or null where the hooks can't run. */
  dir: string | null;
  /** The user who has to own what is locked. */
  owner: number;
  isRoot: boolean;
  /** A person can type. */
  terminal: boolean;
  /** Runs sudo and returns its exit status. A quiet run shows nothing. */
  sudo: (args: string[], quiet?: boolean) => number | null;
  userSettings: string;
}

export const folderOn = (platform: NodeJS.Platform): string | null =>
  platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : platform === 'linux' ? '/etc/claude-code' : null;

export const machine = (): Machine => ({
  dir: folderOn(process.platform),
  owner: 0,
  isRoot: process.getuid?.() === 0,
  terminal: !!process.stdin.isTTY,
  // By its whole path: another `sudo` earlier on the PATH would be handed the password.
  sudo: (args, quiet) => spawnSync('/usr/bin/sudo', args, { stdio: quiet ? 'ignore' : 'inherit' }).status,
  userSettings: join(process.env['CLAUDE_CONFIG_DIR'] || join(homedir(), '.claude'), 'settings.json'),
});

interface Settings {
  path: string;
  text?: string;
  /** Why Claude Code gets nothing from it. */
  problem?: 'unreadable' | 'invalid';
  /** It turns every hook off. */
  off?: boolean;
  hooks: { event: string; matcher: unknown; hook: { command?: unknown } }[];
}

/** A settings file and its hooks, or null where there is none. */
function settingsAt(path: string): Settings | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : { path, problem: 'unreadable', hooks: [] };
  }
  let json: any;
  try {
    json = JSON.parse(text.trim() || '{}');
  } catch {
    // Said below.
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { path, text, problem: 'invalid', hooks: [] };
  const hooks = Object.entries(json.hooks ?? {}).flatMap(([event, groups]) =>
    (Array.isArray(groups) ? groups : []).flatMap((g) =>
      (Array.isArray(g?.hooks) ? g.hooks : []).map((hook: any) => ({ event, matcher: g.matcher, hook: hook ?? {} }))));
  return { path, text, off: json.disableAllHooks === true, hooks };
}

/** The files Claude Code reads there, in its order. */
function managed(dir: string): Settings[] {
  const drop = join(dir, 'managed-settings.d');
  let names: string[] = [];
  try {
    names = readdirSync(drop).filter((n) => n.endsWith('.json') && !n.startsWith('.')).sort();
  } catch {
    // None, or it can't be read, which the check of the folders says.
  }
  return [join(dir, 'managed-settings.json'), ...names.map((n) => join(drop, n))].flatMap((p) => settingsAt(p) ?? []);
}

const cludBug = (s: Settings) => s.hooks.filter((h) => /clud-bug(\.js)?["']?\s+hook\s+(before-command|agent-finished)/.test(String(h.hook.command)));
const OURS = (Object.entries(HOOKS) as [string, { matcher?: string; hooks: object[] }[]][]).map(
  ([event, [group]]) => ({ event, matcher: group!.matcher, hook: group!.hooks[0]! }));

/** Whether this computer has both hooks, of any version, in a managed file or the user's settings. */
export function hooksSetUp(m: Machine): boolean {
  const files = [...(m.dir ? managed(m.dir) : []), settingsAt(m.userSettings) ?? []].flat();
  const commands = files.flatMap(cludBug).map((h) => String(h.hook.command));
  return ['before-command', 'agent-finished'].every((name) => commands.some((c) => c.includes(name)));
}

/** Why someone other than root could change this, or some account couldn't read it, with what to do. */
function loose(path: string, owner: number): string | null {
  let s;
  try {
    s = lstatSync(path, { throwIfNoEntry: false });
  } catch {
    return `${path} can't be read`;
  }
  if (!s) return null;
  if (s.isSymbolicLink()) return `${path} is a link. Replace it with what it points to`;
  const mode = s.isDirectory() ? 0o755 : 0o644;
  const wrong =
    s.uid !== owner ? "isn't owned by root"
    : s.mode & 0o022 ? 'can be written by more than root'
    : (s.mode & (mode & 0o005)) !== (mode & 0o005) ? "can't be read by every account"
    : null;
  return wrong && `${path} ${wrong}. Fix: sudo chown root "${path}" && sudo chmod ${mode.toString(8)} "${path}"`;
}

export function lock(argv: string[], m: Machine = machine()): void {
  parseArgs({ args: argv, options: {} });
  const { dir, owner } = m;
  if (!dir) throw new Error(`lock works on macOS, Linux, and WSL only. The 2 hooks need /bin/sh; see ${GUIDE}`);
  const drop = join(dir, 'managed-settings.d');
  const file = join(drop, 'clud-bug.json');
  const unlocked = (path: string) => [dir, ...(path.startsWith(drop) ? [drop] : []), path].flatMap((p) => loose(p, owner) ?? []);

  /** What is wrong in the other files, and the user's copy. */
  const rest = () => {
    for (const s of managed(dir)) {
      if (s.path === file) continue;
      if (s.problem === 'unreadable') console.log(`${s.path} can't be read, so Claude Code skips it.`);
      if (s.problem === 'invalid') console.log(`${s.path} isn't valid JSON, so Claude Code won't start, for anyone. Fix it by hand.`);
      if (cludBug(s).some((h) => !OURS.some((o) => isDeepStrictEqual(o, h)))) {
        console.log(`${s.path} has a different clud-bug hook, and both would run. Take that one out by hand.`);
      }
      const why = loose(s.path, owner);
      if (why) console.log(`Claude Code obeys this file too: ${why}`);
    }
    const user = settingsAt(m.userSettings);
    if (user && cludBug(user).length) console.log(`${m.userSettings} has the hooks too. That copy can go; clud-bug didn't change it.`);
  };

  /** Said in place of "locked": with this in a managed file, no hook runs. */
  const off = () => {
    const paths = managed(dir).filter((s) => s.off).map((s) => s.path);
    return paths.length ? `not locked: "disableAllHooks" is true in ${paths.join(' and ')}, so the hooks don't run until it's taken out` : null;
  };

  const before = settingsAt(file);
  const locked = managed(dir).filter((s) => !unlocked(s.path).length);
  const holding = OURS.map((o) => locked.find((s) => s.hooks.some((h) => isDeepStrictEqual(o, h))));
  // Its own file has to be right too, if there is one: older hooks there would run beside the new.
  if (holding.every(Boolean) && !loose(drop, owner) && (!before || (before.text === FILE && !unlocked(file).length))) {
    const stopped = off();
    if (!stopped) console.log(`Already locked: the 2 hooks are in ${[...new Set(holding.map((s) => s!.path))].join(' and ')}. Nothing changed.`);
    rest();
    if (stopped) throw new Error(stopped);
    return;
  }

  if (m.isRoot) throw new Error('run it without sudo: clud-bug lock. It asks sudo itself, for the one step that needs it');
  if (!m.terminal) throw new Error('nothing was written: there is no terminal to type a password in. Run it yourself in a terminal: clud-bug lock');
  // -k leaves out a password sudo still remembers, and -n fails where it would have to ask.
  const free = m.sudo(['-k', '-n', '--', '/bin/sh', '-c', ':'], true) === 0;
  console.log(`Writing ${file}\nIt covers every account on this computer, and each needs clud-bug installed.${free ? '' : ' The password question comes from sudo.'}`);
  const status = m.sudo(['-k', '--', '/bin/sh', '-c', AS_ROOT, 'clud-bug-lock', dir, FILE, String(owner)]);
  if (status !== 0) throw new Error(`not locked: sudo didn't finish (exit ${status}), so ${file} was not written`);

  const wrong = [
    ...(settingsAt(file)?.text === FILE ? [] : [`${file} doesn't hold the 2 hooks. Run clud-bug lock again`]),
    ...unlocked(file),
  ];
  if (wrong.length) throw new Error(`not locked:\n${wrong.map((w) => `- ${w}`).join('\n')}`);

  const stopped = off();
  console.log(stopped ? `Wrote ${file}` : `Locked. The 2 hooks are in ${file}`);
  if (before && before.text !== FILE) console.log('It replaced what that file held before.');
  console.log(`To undo: sudo rm "${file}". Do that before you uninstall clud-bug: hooks that can't find it refuse every push and merge.`);
  console.log('To see it, type /status in Claude Code: "Setting sources" names "Enterprise managed settings".');
  if (free) console.log('sudo asks for no password here, so an agent can undo this.');
  rest();
  if (stopped) throw new Error(stopped);
}
