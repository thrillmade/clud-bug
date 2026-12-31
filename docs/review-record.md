# The review record

clud-bug makes sure that work landing on a shared branch was reviewed by an agent that didn't build it. It runs on your machine, inside Claude Code. It never calls a model itself.

It catches mistakes, not bad intent. Someone who wants to get around it can.

**Not built yet,** and only if they prove needed: landing without a pull request, a third reviewer to settle a disagreement (Mantis), and skipping the review for Dependabot.

## How a change lands

1. `clud-bug review <commit>` works out what changed and prints a brief for each reviewer, with a review number in its first line.
2. The chat starts a `reviewer` agent with that brief.
3. When the agent finishes, a hook saves its answer. The chat can't retell it.
   - The agent has to be new, or the one that did the earlier review. One that was already working on something else may have built the change, so its answer doesn't count.
   - An agent that wrote in the repository can't review it: it used an edit tool on a file in it or in 1 of its worktrees before the brief, or anything but the reading tools between 2 reviews, when the chat asked it for something else. Copies of its own and worktrees under a temporary folder are fine.
   - Shell commands during a review aren't judged.
   - The brief has to be there whole. The chat may add to it, and what it added is saved too.
   - A readable answer is never replaced or edited; to correct one, ask for a second look. A later, different one that says something blocks is kept beside it, and holds the landing until a look closes it, even if the same text was refused earlier. Beside a damaged one, any later answer is kept. If an answer couldn't be read, the chat can ask the same agent to finish it. A key we don't know, or 2 answer blocks that differ, can't be read.
4. If something has to be fixed, `clud-bug review <new commit> --after <review number>` prints a brief for 1 second look, at the fix only. If the fix brings in a risk the first review didn't name, there are 2: the first gets the earlier findings, and the second looks only at the new risk. A review takes 1 second look that was reviewed; the next fix goes after that one. A look whose file lists no longer match the change doesn't count here. If a finding is already fixed in the commit the last look reviewed, the next look needs no new change: it only checks the earlier findings. A new commit that changes no files gets a look too.
5. Push. `clud-bug land <pull request or branch>` checks the record, then merges.

**What a look covers.** The files that changed since the last look, and each file the landing branch changed in the meantime where the change still differs from it. Settling a conflict with the change's own side can undo work that landed, and nothing since the last look shows that. The brief lists those files apart, with the command that shows them against the landing branch as it was last merged in. A risk named on one of them counts like any other. A first review covers them too, when the change and the landing branch have merged each other. Where the landing branch took in a history that shares no commit with the change, every file in it counts as changed in the meantime. A merge git makes by itself needs no look.

**What needs no review.** Only a change whose own lists are both empty and that leaves every file on the landing branch as it is when it lands. `review` and `land` work that out the same way, so whenever `land` asks for a review, `review` can make one.

**A missing reason.** When a change has 20 or more changed lines outside docs and touches no decision file, in a repository that keeps them (`docs/decisions-branches/`), the first brief also asks whether the change says why it was made. When the change and the landing branch have merged each other, it is measured from each commit they last shared, and any 1 that calls for a reason is enough. Docs are `docs/**` and `*.md` or `*.mdx` files.

## Settings

`.claude/skills/.clud-bug.json`, always read from the branch the work lands on, never from the change itself, with 1 exception: switching on a repository's first landing branch when that isn't `dev`. Nothing on the branch names it yet, so a change whose own settings file names it may land on it. It counts as not switched on, so it takes 2 reviewers. Once any branch is a landing branch, a change can't name another one this way.

| Key | What it holds |
|---|---|
| `lands` | The branch finished work lands on. `main` and `master` are refused. To move it, see [below](#moving-the-landing-branch). |
| `since` | The commit where this repository switched on. Without it, the repository isn't switched on, and the hook stays out of the way. |
| `risky` | Paths that need a second reviewer, each with the risk in a few words: `{ "db/migrations/**": "saved data" }`. A folder's name covers everything under it, and a leading `/` or `./` is dropped. |

A branch counts as a landing branch only if its own settings name it. With no settings file, the landing branch is `dev`.

`review` takes the branch whose settings name it and that doesn't already hold the commit, else the branch a first switch-on names, else `dev`, and stops if 2 do. It also stops, naming the branch, if a settings file can't be read and no other branch names itself.

### Moving the landing branch

A person does this from their own terminal: `land` and the hook both refuse it. In 1 push, the new branch has to name itself and the old one has to stop. To move from `staging` to a new `dev`:

```bash
git fetch origin
git switch -c dev origin/staging
# In .claude/skills/.clud-bug.json, change "lands" to "dev" and nothing else.
git commit -am "Land on dev"
git push origin dev dev:staging
```

`staging` now holds a file that names `dev`, so it isn't a landing branch, and it can be deleted. If `dev` was there already, merge `staging` into it first. Then set each open pull request's base to `dev`. `check` lists the commit that moved it, since it has no record.

## How many reviewers

1, or 2 when any of these is true:

- The change touches a `risky` path.
- The change touches the checks: `.github/**`, `.claude/**`, `scripts/check.sh`, or the settings file.
- The repository isn't switched on.
- The chat asked for it: `--second "<the risk>"`.

When nothing names the risk, the second brief lists the usual ones: money, sign-in, permissions, saved data, client files, a release, private material made public, and a change to the checks.

The first reviewer, Beetle, looks for anything that could break, whether the docs still match the code, and whether names, numbers, and claims in changed text are true. The second, Wasp, looks only at the named risk. A second look keeps the same names. How to review is up to the `reviewer` role's own instructions; clud-bug adds none.

## What gets saved

While work is open, each brief and each answer, refused ones included, is 1 file in the repository's git folder, under `clud-bug/`. When the work lands, `land` writes each brief with its answer as 1 git note on the commit that landed and on the commit that was reviewed, under `refs/notes/clud-bug`. A refused answer is in the note only where that reviewer has none that counts, and then the first one; the files stay where they are. The note holds the latest review, with the looks before it under `before`. Read it with `git log --notes=clud-bug`. Notes stay on your machine unless you push them.

| Field | What it holds |
|---|---|
| `review` | The review number |
| `commit`, `start` | The commit reviewed, and where the change starts |
| `files` | The files in that range |
| `landed` | The files that also changed on the landing branch, where the change still differs from it |
| `reviewers` | For each: the agent's id, role, and model from Claude Code, and everything the chat said to it. An unknown model is `null`, never a guess. |
| `result` | `clean`, `findings`, or `not reviewed` |
| `findings` | File, line, what breaks, how sure, and whether it blocks |
| `reason` | Whether the change says why it was made |
| `after` | The earlier review, if this is a second look |
| `owner` | The owner's words, if they let a blocking finding through |

An answer that is missing, can't be read, or says a part couldn't be checked is `not reviewed`. That means a part of the change the reviewer couldn't read or check, not a test it would have run somewhere else; that belongs in how sure it is.

So a change with a font, an image, or another binary file that no reviewer could read can't land here, and `--owner` doesn't let it through. A person merges it on GitHub, and `check` lists it.

Each refused answer is kept as a file of its own, and none is replaced. Findings are never read out of one. If its text says something blocks, the whole answer is 1 open item, named by its review number and a hash of its text, until a look answers for it or the owner lets it through. A later readable answer that says something blocks is kept the same way. A look's brief carries the whole text, or the path to it when it is over 4,000 characters. A later readable answer doesn't close it, so a finding sent again shows twice, and 1 look answers for both.

The text says something blocks when the word "block" is left in it, in any case, after every well-formed `"blocks": false` is set aside. A refused answer without it is simply replaced by a fresh review. A damaged refused file is 1 open item too, which also goes once the file it names is deleted. A damaged brief or readable answer stops every command that reads the reviews, and the message names the file and says what to do.

## Landing

`land` fetches first and judges what GitHub has now. It takes `--merge` (it squashes otherwise), `--subject`, `--body-file`, and `--owner`.

`review`, `land`, `check`, and `init` fetch every branch first, in a clone of 1 branch too. When `review` can't, it says so and goes by the copy here. A repository with no `origin` has nothing to fetch. Whatever your git settings say, that fetch changes nothing but origin's copies of branches (`refs/remotes/origin/*`), and drops the copies of branches deleted on GitHub. It also drops other refs kept under `refs/remotes/origin/`, such as pull requests, and your next `git fetch` brings them back. It gets no more history: where a shallow clone's history is too short, run `git fetch --unshallow`.

A fetch gets 5 minutes and every other git command 20 seconds. A git command that is stopped ends the run with what stopped it, and is never read as a no; only `review`'s fetch may fail.

It refuses, with every reason at once and the next command for each. A command names the pull request's own commit, never `HEAD`; after a fix, put the new commit in its place:

- A pull request into any branch that isn't the landing branch. `main` and `master` always.
- A commit that wasn't reviewed. 1 exception: the landing branch was merged into it afterward, and git makes the same files from that merge by itself.
- A review whose file lists don't match the change, worked out again. For a second look, 1 more look after the same review is enough.
- Fewer reviewers than the change needs by today's settings, or the same agent counted twice.
- A blocking finding from any review of a commit in the change, refused answers included, until a later look in its own chain says it's fixed. A look closes only what its brief listed, so a finding that arrives later stays open. `--owner "<their words>"` lets it through, and nothing else, and saves the words and the finding.
- A missing reason. A second look asks again until an answer says written, or not needed and why.
- A pull request into `dev` when another branch names itself the landing branch.
- A change to the settings file that isn't valid or names another landing branch. A broken file on the landing branch is mended this way: the change's settings judge it, with 2 reviewers.
- A check on GitHub that hasn't finished, or whose latest run for its event didn't pass or skip. When GitHub lists none, `land` looks again after 20 seconds. One that failed is refused even where GitHub doesn't require it. If it doesn't matter, a person merges on GitHub, and `check` lists the commit.

When this clone holds a review of a newer commit that builds on GitHub's and isn't on GitHub, `land` names it and the push first, and then every reason about the commit on GitHub. While a blocking finding is open at the newer commit, it names the finding and doesn't offer the push. If it merges anyway, it says what it left out, with any blocking finding open there.

Amending or rebasing drops the reviews of the commits that are gone, findings included. Reviews of commits still in the change stay: amend only the fix, and the first finding is open again, with `land` naming a new look after that review. With no reviewed commit left, it takes a fresh review of the whole change.

It merges the exact commit it checked. It never uses `--admin` or `--auto`. A pull request that [changes nothing](#how-a-change-lands) needs no review. Findings that don't block are printed to be filed.

It prints what the hook couldn't save about the reviews it lands. If the note can't be written, `land` says what to run. Run again on a merged pull request, it writes a missing note, and only if the review holds up.

## `check` and `init`

- `clud-bug check` lists the commits on the landing branch since `since` that have no record, and who wrote each. It follows first parents, skips commits that change no files, and exits 1 if any are left. This finds work merged with GitHub's button or from another machine.
- `clud-bug init [--lands <branch>]` writes the 3 settings and nothing else, with `since` at that branch's commit on origin. It replaces an older settings file that has no `since`, keeping `risky` from whichever file has it (both, if they differ, and it says so) and naming what it dropped. Where origin has no such branch, it prints the command that makes one from the branch origin says is its default. If origin doesn't say, it prints no command, only what to make. It names what an older clud-bug left in the repository (a git `pre-push` hook, `.github/workflows/clud-bug-*.yml`, and a hook in `.claude/settings.json`) and says what to do with each. It deletes none of them. It ends by naming `clud-bug lock` if this computer doesn't have the [2 hooks](#hooks).

## Hooks

Set them up once for every project, in your own terminal:

```bash
clud-bug lock
```

It works on macOS, Linux, and WSL. It asks `sudo` to write 1 file, `clud-bug.json`, in Claude Code's managed settings, which take root to change:

| Computer | File | Who can undo it |
|---|---|---|
| macOS | `/Library/Application Support/ClaudeCode/managed-settings.d/clud-bug.json` | Whoever has an admin password |
| Linux | `/etc/claude-code/managed-settings.d/clud-bug.json` | Whoever has an admin password |
| WSL | `/etc/claude-code/managed-settings.d/clud-bug.json` | Anyone, agents included: `wsl.exe -u root` asks for no password |

- You type your password to `sudo`, and clud-bug never sees it. What runs as root is a short shell script, `AS_ROOT` in [`src/lock.ts`](../src/lock.ts), that writes this file.
- It covers every account on the computer. On an account without `clud-bug` on its `PATH`, every push and merge in Claude Code is refused.
- Claude Code on the web doesn't read it.
- Your own settings can't remove these hooks or turn them off. On macOS and Linux, no agent can without the password. On WSL one can.
- Restart Claude Code, then type `/status`. Its "Setting sources" line has to show `Enterprise managed settings (drop-ins)` or `(file + drop-ins)`, or a list ending in `, merged` that names `file`. `(file)` is enough only when the hooks are in `managed-settings.json` itself. With anything else, such as `(remote)` or `(plist)`, Claude Code isn't using this file, hooks included. Claude Code older than 2.1.83 doesn't read it either.
- If your own settings hold the same hooks, each still runs once. That copy can go once `/status` shows one of those.
- It never edits or deletes another file. It names a managed file that holds a different clud-bug hook, which you take out by hand.
- It fails, and names the file, where another managed file can be changed without root, or one has `"disableAllHooks": true`, which stops every hook.
- Run again, it changes nothing and asks for no password if both current hooks are already in managed files that every account can read and only root can change, the folders too, and its own file, if it's there, is just as it writes it. Otherwise it writes its file again.

To undo it, delete the file. There is no command for that, so that removing it takes you. Do it before you uninstall clud-bug: hooks that can't find clud-bug refuse every push and merge.

```bash
sudo rm "/Library/Application Support/ClaudeCode/managed-settings.d/clud-bug.json"  # macOS
sudo rm /etc/claude-code/managed-settings.d/clud-bug.json                           # Linux and WSL
```

### What the lock doesn't do

- It keeps the hooks in place, not the `clud-bug` program they run. That sits where you, and so an agent, can change it.
- Where `sudo` asks for no password, an agent can undo it.
- If your company sends Claude Code its settings from a server or through device management, Claude Code by default ignores this file, hooks included.
- It doesn't check the folders above `ClaudeCode` or `claude-code`, or macOS access lists.

### What the hooks do

- **When an agent finishes** (`SubagentStop`, `clud-bug hook agent-finished`): saves the answer if its brief had a review number. Otherwise it does nothing.
- **Before a merge or a push** (`PreToolUse` on `Bash`, `Monitor`, and GitHub's merge tools, `clud-bug hook before-command`): in a repository that is switched on, a merge of any pull request or a push to the landing branch is refused with "use clud-bug land". So is a command whose target it can't tell, and one it crashes on. A folder it can't tell matters only when the command starts in a switched-on repository.
  - It reads a variable or an array that the same command set to plain text, `$(cat <<'EOF' ...)` included, and drops one set to nothing. It reads what a test, arithmetic, an array, a `case` pattern, or an unquoted heredoc substitutes.
  - Where the command says push or merge and it can't tell where a `[[ ]]`, an array, or a `case` pattern ends, it is refused.
  - Where the command says push or merge, a program that is all 1 variable it can't read, such as `$CMD` or `eval "$CMD"`, is refused.
  - A GraphQL query it can't read in full passes only if what it can read shows a query, or a mutation with its field written out.
  - It doesn't guard `main`. Nothing lands there with this tool, so a push to it passes. Protect it on GitHub.
  - A branch pushed by its name alone goes where git would send it: `remote.<name>.push` first, then its upstream if `push.default` is `upstream`. A delete goes by the name as written. Flags are read as git reads them, short ones run together (`-fd`) and long ones cut short (`--del`) included.
  - A push that can move or delete the landing branch along with others counts as a push to it: `--mirror`, a remote set to `mirror`, `--prune` with every branch, and a pattern that reaches it.
  - A clone that is shallow, has 1 branch, or hasn't fetched may not know that the repository is switched on. When nothing in it says so, the hook asks GitHub about a merge, and about a push to `dev`, and nothing else. If GitHub can't be asked, both pass. A push also passes if GitHub isn't the host, which has to have `github` in its name. The questions for 1 command get 12 seconds in all. Where the settings file on GitHub isn't a JSON object, the command is refused, with the file and branch named, if "since" is in it. Without that, the branch was never switched on.
  - For a merge in another repository it asks GitHub, looking at `dev` and at the branch the default branch names. If GitHub can't be asked, the merge is refused. A push to another repository's address isn't judged: it passes without asking.

`clud-bug` has to be on the `PATH`. `onFailure` needs Claude Code 2.1.295 or later; with it, a check that runs past 30 seconds blocks the command too.

The first command starts clud-bug only when the event mentions push, merge, or graphql, so a missing or broken clud-bug refuses those and nothing else.

### Without the admin password, or on Windows

Paste this into `~/.claude/settings.json`, merged with any hooks already there. It needs clud-bug 2.0.0 or later. An agent running as you can take it out again.

`lock` doesn't run on Windows. The hooks call `/bin/sh`, so they need a shell that has it, and clud-bug isn't tested on Windows.

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|Monitor|mcp__.*__merge_pull_request",
        "hooks": [
          {
            "type": "command",
            "command": "/bin/sh -c 'e=$(cat); case $e in *[Pp][Uu][Ss][Hh]*|*[Mm][Ee][Rr][Gg][Ee]*|*[Gg][Rr][Aa][Pp][Hh][Qq][Ll]*) ;; *) exit 0 ;; esac; printf %s \"$e\" | clud-bug hook before-command; s=$?; [ $s -eq 0 ] && exit 0; [ $s -eq 2 ] || echo \"clud-bug: the check could not run (exit $s), so this command is refused\" >&2; exit 2'",
            "timeout": 30,
            "onFailure": "block"
          }
        ]
      }
    ],
    "SubagentStop": [
      {
        "hooks": [{ "type": "command", "command": "clud-bug hook agent-finished || true" }]
      }
    ]
  }
}
```
