// `clud-bug lock`, against a throwaway folder and a stand-in `sudo` that runs as you. Needs `npm run build` first.

import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { folderOn, HOOKS, lock, machine } from '../dist/lock.js';
import { cleanUp, MAIN, temp, world, write } from './small-kit.js';

afterAll(cleanUp);

let said;
beforeEach(() => {
  said = [];
  vi.spyOn(console, 'log').mockImplementation((line) => said.push(line));
});
afterEach(() => vi.restoreAllMocks());

const FILE = JSON.stringify({ hooks: HOOKS }, null, 2) + '\n';

/**
 * A computer with nothing on it. `calls` are the sudo calls; `edit` changes the script sudo is handed,
 * and `root` stands in for the whole of it.
 */
function computer({ free = false, edit = (s) => s, root, ...more } = {}) {
  const top = temp();
  const dir = join(top, 'Application Support', 'ClaudeCode');
  const calls = [];
  const c = {
    dir,
    drop: join(dir, 'managed-settings.d'),
    file: join(dir, 'managed-settings.d', 'clud-bug.json'),
    base: join(dir, 'managed-settings.json'),
    calls,
    writes: () => calls.filter((a) => !a.includes('-n')),
    owner: process.getuid(),
    isRoot: false,
    wsl: false,
    terminal: true,
    userSettings: join(top, 'home', 'settings.json'),
    sudo(args) {
      calls.push(args);
      if (args.includes('-n')) return free ? 0 : 1;
      c.saidBefore = said.join('\n');
      if (root) return root(c);
      const [, , sh, flag, script, ...rest] = args;
      // A umask that would leave everything private, to show the modes don't come from it.
      const r = spawnSync('/bin/sh', ['-c', 'umask 077; exec "$@"', 'sh', sh, flag, edit(script), ...rest], { encoding: 'utf8' });
      c.stderr = r.stderr;
      return r.status;
    },
    ...more,
  };
  return c;
}
const mode = (path) => statSync(path).mode & 0o7777;
const read = (path) => readFileSync(path, 'utf8');
const locks = (c) => {
  said.length = 0;
  lock([], c);
  return said.join('\n');
};
/** Managed files as an admin would leave them. */
function put(c, path, body) {
  write(c.dir, { [path.slice(c.dir.length + 1)]: typeof body === 'string' ? body : JSON.stringify(body) });
  for (const p of [c.dir, c.drop, path]) if (existsSync(p)) chmodSync(p, p === path ? 0o644 : 0o755);
}
const older = { hooks: { SubagentStop: [{ hooks: [{ type: 'command', command: 'clud-bug hook agent-finished' }] }] } };

describe('a first lock', () => {
  test('writes the 2 hooks to its own file, readable by all and writable by its owner alone', () => {
    const c = computer();
    const out = locks(c);
    expect(read(c.file)).toBe(FILE);
    expect(JSON.parse(read(c.file))).toEqual({ hooks: HOOKS });
    expect([mode(c.dir), mode(c.drop), mode(c.file)]).toEqual([0o755, 0o755, 0o644]);
    expect(readdirSync(c.drop)).toEqual(['clud-bug.json']);
    expect(out).toContain(`Locked. The 2 hooks are in ${c.file}`);
    expect(out).toContain(`To undo: sudo rm "${c.file}". Do that before you uninstall clud-bug`);
    expect(out).toContain('/status');
    expect(out).not.toContain('agent can undo');
    expect(out).not.toContain('replaced');
    expect(out).not.toContain('can go');
  });

  test('says what it will do first, then asks sudo once, forgetting any password it remembers', () => {
    const c = computer();
    locks(c);
    expect(c.saidBefore).toContain(`Writing ${c.file}`);
    expect(c.saidBefore).toContain('every account on this computer, and each needs clud-bug installed. The password question comes from sudo.');
    expect(c.writes()).toHaveLength(1);
    const [args] = c.writes();
    expect(args.slice(0, 4)).toEqual(['-k', '--', '/bin/sh', '-c']);
    // What lands travels as an argument, so there is no file for another program to swap.
    expect(args.slice(5)).toEqual(['clud-bug-lock', c.dir, FILE, String(c.owner)]);
    expect(c.calls).toHaveLength(2);
  });

  test('leaves every other managed file as it was', () => {
    const c = computer();
    put(c, c.base, '{"model": "x"}');
    put(c, join(c.drop, 'other.json'), '{"env": {}}');
    locks(c);
    expect([read(c.base), read(join(c.drop, 'other.json'))]).toEqual(['{"model": "x"}', '{"env": {}}']);
    expect(readdirSync(c.drop).sort()).toEqual(['clud-bug.json', 'other.json']);
  });

  test('says an agent can undo it where sudo asks for no password', () => {
    const c = computer({ free: true });
    const out = locks(c);
    expect(read(c.file)).toBe(FILE);
    expect(out).toContain('sudo asks for no password here, so an agent can undo this.');
    expect(out).not.toContain('password question');
  });

  test("says the copy in the user's settings can go, and leaves it", () => {
    const c = computer();
    const mine = JSON.stringify({ hooks: HOOKS });
    write(join(c.userSettings, '..'), { 'settings.json': mine });
    expect(locks(c)).toContain(`${c.userSettings} has the hooks too. That copy can go`);
    expect(read(c.userSettings)).toBe(mine);
  });
});

describe('a run that does not finish', () => {
  test.each([
    ['fails', (s) => s.replace('\nsync\n', '\nfalse\n')],
    ['is interrupted', (s) => s.replace('\nsync\n', '\nkill -TERM $$\n')],
  ])('leaves the earlier file when it %s, and no other', (_, edit) => {
    const c = computer({ edit });
    put(c, c.file, older);
    expect(() => locks(c)).toThrow(`not locked: sudo didn't finish`);
    expect(read(c.file)).toBe(JSON.stringify(older));
    expect(readdirSync(c.drop)).toEqual(['clud-bug.json']);
  });

  test('has no half-written .json file in the folder before the rename', () => {
    const c = computer({ edit: (s) => s.replace('\nsync\n', '\nls -A "$drop" >&2\n') });
    locks(c);
    expect(c.stderr.trim()).toMatch(/^\.clud-bug\.\w{6}$/);
  });

  test.each(['dir', 'drop'])('does not follow a link in the place of the %s folder', (which) => {
    const c = computer();
    const elsewhere = temp();
    chmodSync(elsewhere, 0o700);
    write(join(c[which], '..'), { keep: '' });
    symlinkSync(elsewhere, c[which]);
    expect(() => locks(c)).toThrow('not locked');
    expect([mode(elsewhere), readdirSync(elsewhere)]).toEqual([0o700, []]);
  });
});

describe('it reads back what it wrote', () => {
  const wrote = (then) => (c) => {
    write(c.drop, { 'clud-bug.json': FILE });
    for (const p of [c.dir, c.drop]) chmodSync(p, 0o755);
    chmodSync(c.file, 0o644);
    then(c);
    return 0;
  };
  test.each([
    ['nothing was written', () => 0, "doesn't hold the 2 hooks"],
    ['other text is there', wrote((c) => writeFileSync(c.file, '{}')), "doesn't hold the 2 hooks"],
    ['others can write the file', wrote((c) => chmodSync(c.file, 0o666)), 'clud-bug.json can be written by more than root. Fix: sudo chown root'],
    ['the group can write the drop-in folder', wrote((c) => chmodSync(c.drop, 0o775)), 'managed-settings.d can be written by more than root'],
    ['others can write the folder above', wrote((c) => chmodSync(c.dir, 0o757)), 'ClaudeCode can be written by more than root'],
    ['some accounts cannot read it', wrote((c) => chmodSync(c.file, 0o600)), "can't be read by every account"],
  ])('and refuses when %s', (_, root, why) => {
    const c = computer({ root });
    expect(() => locks(c)).toThrow(why);
    expect(said.join('\n')).not.toContain('Locked');
  });

  test('and refuses a file that somebody else owns', () => {
    const c = computer({ owner: process.getuid() + 1, root: wrote(() => {}) });
    expect(() => locks(c)).toThrow("isn't owned by root");
  });
});

describe('run again', () => {
  test('changes nothing and asks for no password, with or without a terminal', () => {
    const c = computer();
    locks(c);
    const then = statSync(c.file).mtimeMs;
    c.calls.length = 0;
    c.terminal = false;
    expect(locks(c)).toBe(`Already locked: the 2 hooks are in ${c.file}. Nothing changed.`);
    expect(c.calls).toEqual([]);
    expect(statSync(c.file).mtimeMs).toBe(then);
  });

  test.each(['base', 'another drop-in'])('takes the hooks as locked in %s', (where) => {
    const c = computer();
    const path = where === 'base' ? c.base : join(c.drop, 'hand.json');
    put(c, path, { model: 'x', hooks: HOOKS });
    expect(locks(c)).toBe(`Already locked: the 2 hooks are in ${path}. Nothing changed.`);
    expect(c.calls).toEqual([]);
    expect(existsSync(c.file)).toBe(false);
  });

  test('does not take them as locked in a file others can write, and says so', () => {
    const c = computer();
    put(c, c.base, { hooks: HOOKS });
    chmodSync(c.base, 0o666);
    expect(() => locks(c)).toThrow(`not locked: ${c.base} can be written by more than root. Fix: sudo chown root "${c.base}" && sudo chmod 644 "${c.base}"`);
    expect(read(c.file)).toBe(FILE);
  });

  test('writes its file again when others can write it', () => {
    const c = computer();
    locks(c);
    chmodSync(c.file, 0o666);
    expect(locks(c)).toContain('Locked.');
    expect(mode(c.file)).toBe(0o644);
  });

  test.each([
    ['older hooks', JSON.stringify(older)],
    ['text that is not JSON', '{ nope'],
  ])('replaces its own file when it holds %s, even with the hooks in another', (_, body) => {
    const c = computer();
    put(c, c.base, { hooks: HOOKS });
    put(c, c.file, body);
    const out = locks(c);
    expect(read(c.file)).toBe(FILE);
    expect(out).toContain('It replaced what that file held before.');
  });

  test.each([
    ['an older command', older],
    ['a narrower matcher', { hooks: { PreToolUse: [{ ...HOOKS.PreToolUse[0], matcher: 'Bash' }] } }],
  ])("names somebody else's file with %s, which would run too", (_, body) => {
    const c = computer();
    put(c, c.base, body);
    expect(locks(c)).toContain(`${c.base} has a different clud-bug hook, and both would run. Take that one out by hand.`);
    expect(locks(c)).toContain('Take that one out by hand.');
    expect(read(c.base)).toBe(JSON.stringify(body));
  });

  test('says which managed file cannot be parsed or read, and still locks', () => {
    const c = computer();
    put(c, c.base, '{ nope');
    put(c, join(c.drop, 'private.json'), '{}');
    chmodSync(join(c.drop, 'private.json'), 0);
    put(c, join(c.drop, 'odd.json'), { hooks: { Stop: [null, { hooks: [null] }], PreToolUse: 1 } });
    const out = locks(c);
    expect(out).toContain('Locked.');
    expect(out).toContain(`${c.base} isn't valid JSON, so Claude Code won't start`);
    expect(out).toContain(`${join(c.drop, 'private.json')} can't be read, so Claude Code skips it.`);
  });
});

describe('a managed file that stops the hooks or Claude Code', () => {
  test.each(['the base file', 'another drop-in'])('is not called locked when %s turns every hook off', (where) => {
    const c = computer();
    const path = where === 'the base file' ? c.base : join(c.drop, 'z.json');
    put(c, path, { disableAllHooks: true });
    const why = `not locked: "disableAllHooks" is true in ${path}, so the hooks don't run until it's taken out`;
    expect(() => locks(c)).toThrow(why);
    expect(read(c.file)).toBe(FILE);
    expect(said.join('\n')).not.toMatch(/locked/i);
    // The second run finds them in place, and still may not say so.
    c.calls.length = 0;
    expect(() => locks(c)).toThrow(why);
    expect(c.calls).toEqual([]);
    expect(said.join('\n')).not.toMatch(/locked/i);
  });

  test.each(['[]', '3', 'null', '"x"'])('is called invalid when it holds %s', (body) => {
    const c = computer();
    put(c, c.base, body);
    expect(locks(c)).toContain(`${c.base} isn't valid JSON, so Claude Code won't start`);
  });

  test.each(['', '\n'])('is nothing to remark on when it is empty (%j)', (body) => {
    const c = computer();
    put(c, c.base, body);
    expect(locks(c)).not.toContain(c.base);
  });
});

describe('another managed file that more than root can change', () => {
  const another = (c) => join(c.drop, 'z.json');
  const writable = (c) => {
    put(c, another(c), {});
    chmodSync(another(c), 0o664);
  };

  test.each([
    ['others can write it', writable, 'can be written by more than root'],
    ['it is broken and others can write it', (c) => (put(c, another(c), '{ nope'), chmodSync(another(c), 0o646)), 'can be written by more than root'],
    ['it is a link to nothing', (c) => (write(c.drop, { keep: '' }), symlinkSync(join(temp(), 'gone'), another(c))), 'is a link'],
  ])('is not called locked when %s, on either run', (_, make, why) => {
    const c = computer();
    make(c);
    const message = `not locked: ${another(c)} ${why}`;
    expect(() => locks(c)).toThrow(message);
    expect(read(c.file)).toBe(FILE);
    expect(said.join('\n')).not.toMatch(/(^|\n)(already )?locked/i);
    said.length = 0;
    c.calls.length = 0;
    expect(() => locks(c)).toThrow(message);
    expect(c.calls).toEqual([]);
    expect(said.join('\n')).not.toMatch(/(^|\n)(already )?locked/i);
  });

  test('is only a note when root alone can change it, though not every account can read it', () => {
    const c = computer();
    put(c, another(c), {});
    chmodSync(another(c), 0o600);
    expect(locks(c)).toContain(`${another(c)} can't be read by every account`);
    expect(said.join('\n')).toContain('Locked.');
  });
});

describe('on WSL', () => {
  const LINE = 'On WSL, `wsl.exe -u root` gives root with no password, so an agent can still undo this.';

  test('locks, and says on both runs that an agent can still undo it', () => {
    const c = computer({ wsl: true });
    expect(locks(c)).toContain('Locked.');
    expect(said).toContain(LINE);
    expect(locks(c)).toContain('Already locked');
    expect(said).toContain(LINE);
  });

  test('is not mentioned anywhere else', () => {
    const c = computer();
    expect(locks(c)).not.toContain('WSL');
    expect(locks(c)).not.toContain('WSL');
  });
});

describe('the lines it prints', () => {
  test('are 5 for a first lock, with the restart, and what /status has to show', () => {
    const c = computer();
    const lines = locks(c).split('\n');
    expect(lines).toHaveLength(5);
    expect(lines.at(-1)).toBe('Restart Claude Code, then type /status: "Setting sources" has to show "Enterprise managed settings (drop-ins)" or "(file + drop-ins)".');
  });

  test('keep the copy in the user settings until /status shows the file in use', () => {
    const c = computer();
    write(join(c.userSettings, '..'), { 'settings.json': JSON.stringify({ hooks: HOOKS }) });
    expect(locks(c)).toContain('That copy can go once /status shows that;');
    expect(locks(c)).toContain('That copy can go once /status shows "Enterprise managed settings (drop-ins)" or "(file + drop-ins)";');
  });

  test('ask for "file" where the hooks are in the base file', () => {
    const c = computer();
    put(c, c.base, { hooks: HOOKS });
    write(join(c.userSettings, '..'), { 'settings.json': JSON.stringify({ hooks: HOOKS }) });
    expect(locks(c)).toContain('once /status shows "Enterprise managed settings (file)" or "(file + drop-ins)";');
  });
});

describe('who and where', () => {
  test('writes nothing with no terminal to type into', () => {
    const c = computer({ terminal: false });
    expect(() => locks(c)).toThrow('Run it yourself in a terminal: clud-bug lock');
    expect(c.calls).toEqual([]);
    expect(existsSync(c.dir)).toBe(false);
  });

  test('will not run as root', () => {
    const c = computer({ isRoot: true });
    expect(() => locks(c)).toThrow('run it without sudo');
    expect(c.calls).toEqual([]);
  });

  test('knows the folder on macOS, Linux, and WSL, and says where to look anywhere else', () => {
    expect(folderOn('darwin')).toBe('/Library/Application Support/ClaudeCode');
    expect(folderOn('linux')).toBe('/etc/claude-code');
    expect(folderOn('win32')).toBeNull();
    expect(() => locks(computer({ dir: null }))).toThrow('macOS, Linux, and WSL only. The 2 hooks need /bin/sh; see https://github.com/thrillmade/clud-bug/blob/main/docs/review-record.md#hooks');
  });

  test('takes no arguments, and there is no unlock', () => {
    for (const args of [['now'], ['--yes']]) {
      const c = computer();
      expect(() => lock(args, c)).toThrow();
      expect(c.calls).toEqual([]);
    }
    const run = (...args) => spawnSync('node', [MAIN, ...args], { encoding: 'utf8' });
    expect(run('lock', '--yes').stderr).toContain("Unknown option '--yes'");
    expect(run('unlock').stderr).toContain('there is no command "unlock"');
    expect(run('help').stdout).toContain('clud-bug lock');
  });

  test("looks for the user's settings where Claude Code does, and demands root's ownership", () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', '/somewhere');
    expect(machine()).toMatchObject({ owner: 0, userSettings: '/somewhere/settings.json' });
    vi.unstubAllEnvs();
  });
});

test('the page gives the same hooks to paste', () => {
  const page = read(fileURLToPath(new URL('../docs/review-record.md', import.meta.url)));
  const block = [...page.matchAll(/^```json\n([\s\S]*?)^```$/gm)].map((m) => m[1]).find((j) => j.includes('PreToolUse'));
  expect(JSON.parse(block)).toEqual({ hooks: HOOKS });
});

describe('init', () => {
  const ADMIN = new URL('../dist/admin.js', import.meta.url).href;
  const LINE = "The 2 hooks aren't set up on this computer.";
  /** `init` in a new repository, on a computer that has only what `c` holds. */
  function init(c) {
    const w = world({ settings: null });
    const on = JSON.stringify({ dir: c.dir, userSettings: c.userSettings });
    const r = spawnSync('node', ['--input-type=module', '-e', `import { init } from '${ADMIN}'; init([], ${on});`], { cwd: w.repo, encoding: 'utf8', env: w.env });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.trim();
  }
  const [before, finished] = [{ hooks: { PreToolUse: HOOKS.PreToolUse } }, { hooks: { SubagentStop: HOOKS.SubagentStop } }];

  test('ends by naming lock when the hooks are nowhere, or only 1 of them is', () => {
    const c = computer();
    expect(init(c).split('\n').at(-1)).toBe(`${LINE} Run: clud-bug lock`);
    write(join(c.userSettings, '..'), { 'settings.json': JSON.stringify(finished) });
    expect(init(c)).toContain(LINE);
  });

  test("says nothing when they are in managed files, in the user's settings, or 1 in each", () => {
    const inManaged = computer();
    put(inManaged, inManaged.base, { hooks: HOOKS });
    expect(init(inManaged)).not.toContain(LINE);
    const inUser = computer();
    write(join(inUser.userSettings, '..'), { 'settings.json': JSON.stringify({ hooks: HOOKS }) });
    expect(init(inUser)).not.toContain(LINE);
    const split = computer();
    put(split, split.base, before);
    write(join(split.userSettings, '..'), { 'settings.json': JSON.stringify(finished) });
    expect(init(split)).not.toContain(LINE);
  });

  test('points to the page where lock does not work', () => {
    expect(init({ ...computer(), dir: null })).toContain(`${LINE} See https://github.com/thrillmade/clud-bug/blob/main/docs/review-record.md#hooks`);
  });
});
