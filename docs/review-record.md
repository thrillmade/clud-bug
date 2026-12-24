# The review record

clud-bug makes sure that work landing on a shared branch was reviewed by an agent that didn't build it. It runs on your machine, inside Claude Code. It never calls a model itself.

It catches mistakes, not bad intent. Someone who wants to get around it can.

**Not built yet:** `land`, `check`, `init`, and the hook before a merge or a push. Later, if they prove needed: landing without a pull request, a third reviewer to settle a disagreement, and skipping the review for Dependabot.

## How a change lands

1. `clud-bug review <commit>` works out what changed and prints a brief for each reviewer, with a review number in its first line.
2. The chat starts a `reviewer` agent with that brief.
3. When the agent finishes, a hook saves its answer. The chat can't retell it.
   - The agent has to be new, or the one that did the earlier review. One that was already working on something else may have built the change, so its answer doesn't count.
   - The brief has to be there whole. The chat may add to it, and what it added is saved too.
   - A readable answer is never replaced. If an answer couldn't be read, the chat can ask the same agent to finish it.
4. If something has to be fixed, `clud-bug review <new commit> --after <review number>` prints a brief for 1 second look, at the fix only. If the fix brings in a risk the first review didn't name, there are 2: the first gets the earlier findings, and the second looks only at the new risk.
5. `clud-bug land <pull request>` checks the record, then merges.

**A missing reason.** When a change has 20 or more changed lines outside docs and touches no decision file, in a repository that keeps them (`docs/decisions-branches/`), the first brief also asks whether the change says why it was made. Docs are `docs/**` and `*.md` or `*.mdx` files.

## Settings

`.claude/skills/.clud-bug.json`, always read from the branch the work lands on, never from the change itself.

| Key | What it holds |
|---|---|
| `lands` | The branch finished work lands on. `main` and `master` are refused. |
| `since` | The commit where this repository switched on. Without it, the repository isn't switched on, and the hook stays out of the way. |
| `risky` | Paths that need a second reviewer, each with the risk in a few words: `{ "db/migrations/**": "saved data" }` |

A branch counts as a landing branch only if its own settings name it. With no settings file, the landing branch is `dev`.

`review` takes the branch whose settings name it and that doesn't already hold the commit, else `dev`, and stops if 2 do.

## How many reviewers

1, or 2 when any of these is true:

- The change touches a `risky` path.
- The change touches the checks: `.github/**`, `.claude/**`, `scripts/check.sh`, or the settings file.
- The repository isn't switched on.
- The chat asked for it: `--second "<the risk>"`.

When nothing names the risk, the second brief lists the usual ones: money, sign-in, permissions, saved data, client files, a release, private material made public, and a change to the checks.

The first reviewer looks for anything that could break, whether the docs still match the code, and whether names, numbers, and claims in changed text are true. The second looks only at the named risk. How to review is up to the `reviewer` role's own instructions; clud-bug adds none.

## What gets saved

While work is open, each brief and each answer is 1 file in the repository's git folder, under `clud-bug/`. When the work lands, `land` writes them as 1 git note on the commit that landed and on the commit that was reviewed, under `refs/notes/clud-bug`. Read it with `git log --notes=clud-bug`. Notes stay on your machine unless you push them.

| Field | What it holds |
|---|---|
| `review` | The review number |
| `commit`, `start` | The commit reviewed, and where the change starts |
| `files` | The files in that range |
| `reviewers` | For each: the agent's id, role, and model from Claude Code, and what it was asked. An unknown model is `null`, never a guess. |
| `result` | `clean`, `findings`, or `not reviewed` |
| `findings` | File, line, what breaks, how sure, and whether it blocks |
| `reason` | Whether the change says why it was made |
| `after` | The earlier review, if this is a second look |
| `owner` | The owner's words, if they let a blocking finding through |

An answer that is missing, can't be read, or says a part couldn't be checked is `not reviewed`. That means a part of the change the reviewer couldn't read or check, not a test it would have run somewhere else; that belongs in how sure it is.

## What `land` refuses

- A pull request into any branch that isn't the landing branch.
- A commit that wasn't reviewed. 1 exception: the landing branch was merged into it afterward, and git makes the same files from that merge by itself.
- A review whose file list doesn't match the change, worked out again.
- Fewer reviewers than the change needs, or the same agent counted twice.
- A blocking finding that is still open. `--owner "<their words>"` lets it through and saves the words.
- A missing reason: 20 or more changed lines outside docs with no decision file, in a repository that keeps them.
- A check on GitHub that failed or hasn't finished.

It merges the exact commit it checked. It never uses `--admin` or `--auto`.

## The other 2 commands

- `clud-bug check` lists the commits on the landing branch since `since` that have no record. This finds work merged with GitHub's button or from another machine.
- `clud-bug init` writes the settings file and nothing else.

## Hooks

Both belong in `~/.claude/settings.json`, once for every project. clud-bug doesn't put them there itself.

- **When an agent finishes:** saves the answer if its brief had a review number. Otherwise it does nothing.
- **Before a merge or a push:** in a repository that is switched on, a merge into the landing branch or a push to it is refused with "use clud-bug land". If the hook crashes or is too slow, the command is refused.
