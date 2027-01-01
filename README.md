# clud-bug

clud-bug makes sure that work landing on a shared branch was reviewed by an agent that didn't build it.

## The problem

An agent that writes a change and then reviews it tends to miss the same things twice. A rule that says "get a second review" is easy to skip, and afterward nobody can tell whether it happened.

clud-bug writes the brief for the reviewer, saves the reviewer's answer itself, and merges only when the record holds up. It runs on your machine, inside [Claude Code](https://claude.com/claude-code). It never calls a model itself.

## The 2 reviewers

| Name | When | What it looks for |
|---|---|---|
| Beetle | Every change | Anything that could break. |
| Wasp | Only risky work | Only the named risk. |

A second look at a fix keeps the same names.

## The 5 commands

| Command | What it does |
|---|---|
| `clud-bug review <commit>` | Works out what changed and prints a brief for each reviewer. |
| `clud-bug land <pull request or branch>` | Checks the record, then merges. |
| `clud-bug check` | Lists the commits that landed with no record. |
| `clud-bug init [--lands <branch>]` | Writes the settings file, `.claude/skills/.clud-bug.json`. |
| `clud-bug lock` | Sets up the 2 hooks where your own settings can't turn them off. |

## The 2 hooks

`clud-bug lock` sets up both in Claude Code's managed settings, once for every project. [The review record](docs/review-record.md#hooks) has what it writes, who can still undo it, and how to paste them instead.

- **When an agent finishes**, clud-bug saves the reviewer's answer.
- **Before a merge or a push**, clud-bug refuses one that would skip `clud-bug land`.

## A first run

You need Node 22.12 or later, git, the [GitHub CLI](https://cli.github.com) signed in, Claude Code with an agent named `reviewer`, and a repository on GitHub with a `dev` branch, or another branch that finished work lands on (step 3).

The `reviewer` agent is a file that tells Claude Code how to review, and clud-bug doesn't ship one. You can copy [reviewer.md](https://github.com/thrillmade/thrill-skills/blob/main/.claude/agents/reviewer.md) from thrillmade/thrill-skills into `~/.claude/agents/`, where every project finds it.

1. Install it, so `clud-bug` is on your `PATH`:

   ```bash
   npm install -g clud-bug
   ```

2. Set up the [2 hooks](docs/review-record.md#hooks). Run this in your own terminal, on macOS, Linux, or WSL. It asks for your admin password:

   ```bash
   clud-bug lock
   ```

   Without that password, or on Windows, [see the other way](docs/review-record.md#without-the-admin-password-or-on-windows).

3. Switch a repository on. Run this on a new branch, then open a pull request into `dev`:

   ```bash
   git switch -c switch-on-clud-bug origin/dev
   clud-bug init
   git add .claude/skills/.clud-bug.json
   git commit -m "Switch on clud-bug"
   git push -u origin switch-on-clud-bug
   gh pr create --base dev --fill
   ```

   If your finished work lands on another branch, run `clud-bug init --lands <branch>` and use that name in place of `dev`.

4. Get it reviewed. The command prints 2 briefs, 1 for Beetle and 1 for Wasp, because the repository isn't switched on yet:

   ```bash
   clud-bug review HEAD
   ```

   In Claude Code, send each brief whole to its own new `reviewer` agent.

5. Land it:

   ```bash
   clud-bug land switch-on-clud-bug
   ```

From then on, every change takes the same path: branch, pull request, review, land.

## What it doesn't do

- It doesn't stop someone who wants to get around it. It catches mistakes, not bad intent.
- It doesn't review anything itself. The `reviewer` agent does, by its own instructions.
- It never merges into `main` or `master`.
- It doesn't land work without a pull request.
- It doesn't set up its hooks until you run `clud-bug lock` or paste them.
- It doesn't push its records. They are git notes and stay on your machine unless you push them.

The hosted version of clud-bug is parked.

## Details

[The review record](docs/review-record.md) covers the settings, when a change needs 2 reviewers, what gets saved, and what `land` refuses.

## Work on clud-bug

`scripts/check.sh` runs every check.

## License

[MIT](LICENSE)
