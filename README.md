# Clud Bug 🐛
### A field guide to specimens crawling your code

> **[cludbug.dev](https://cludbug.dev)** · live field journal.

Clud Bug is **skill-driven PR review** for your GitHub repo. Ship a brand-voice skill, get brand reviews. Ship a compliance skill, get PII checks on every diff. Each finding cites the skill that motivated it — the bot's authority comes from your specimens, not from generic advice.

Four baseline skills ship by default — covering bug-finding, evidence-based review discipline, pattern conformity, and agent coordination. Add more from [skills.sh](https://skills.sh) or write your own — the bot loads them automatically.

One command to install. The first PR you open afterwards gets a real review back — typically within two minutes.

> Version 2.0.0, not yet published, is a much smaller tool that runs only on your machine. [The review record](docs/review-record.md) describes it. The rest of this page is about the versions before it.

## Quickstart

```bash
cd your-repo
npx clud-bug init
git add .claude .github/workflows/clud-bug-review.yml
git commit -m "Add clud-bug PR review"
git push

# OR — install the full SkDD toolchain (clud-bug + logmind) in one go:
npx clud-bug init --with-skdd   # subprocesses to `pip install logmind && logmind init`
```

Then in your repo on GitHub:
**Settings → Secrets and variables → Actions → New repository secret** → set `ANTHROPIC_API_KEY`.

Open a PR. A review comment should appear within ~2 minutes.

## What `clud-bug init` does

The naturalist arrives at your repo, surveys the habitat, and assembles a field kit:

1. **Surveys habitat.** Reads `package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, etc., to learn what your stack is.
2. **Consults [skills.sh](https://skills.sh).** Pulls review skills relevant to your dependencies (e.g. a Next.js project gets Next.js review specimens).
3. **Pins baseline specimens** that enforce review discipline regardless of stack:
   - `critical-issues-only` — flag bugs, security, perf only. Skip nits.
   - `evidence-based-review` — every claim must quote the line being criticized.
   - `respect-existing-conventions` — don't suggest fights with the codebase's patterns.
   - `clud-bug-collaboration` — guidance for any other Claude Code agents working in your repo: how to coexist with bot review threads, how to read the gate, why workflow self-mods break the action, etc.
4. **Writes** the chosen specimens to `.claude/skills/<name>/SKILL.md` (Claude Code auto-loads them in the GitHub Action).
5. **Drafts the field kit** at `.github/workflows/clud-bug-review.yml` with your project description filled in and the right permissions/tool allowlist for `gh pr comment` to actually post.
6. **Briefs other agents** by adding a `<!-- clud-bug-start --> ... <!-- clud-bug-end -->` block to `AGENTS.md` — and only to `AGENTS.md` (creating it if missing; it's the cross-tool canonical). Per-tool files that already exist — `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.cursorrules`, `.windsurfrules`, `.clinerules`, `.continuerules`, `.cursor/rules/*.md` — get a one-line redirect stub pointing back at `AGENTS.md`, never a copy of the instructions. One source, seven pointers, one drift rate. If a file already redirects (a `@AGENTS.md` import, logmind's stub, or any link to `AGENTS.md`) it's left untouched, and anything you hand-wrote around our block is preserved. Re-runs replace the block in `AGENTS.md` in place. Files you didn't already have are left uncreated — no proliferating stubs.
7. **Registers the harness attestation** — two Claude Code hooks in `.claude/settings.json` plus the `.claude/agents/clud-bug-reviewer.md` subagent definition, so the harness itself records which reasoners reviewed a change. See [Harness attestation](#harness-attestation--the-record-of-which-reasoners-actually-ran). Skipped by `--no-hooks`.
8. **Offers to enable `required_conversation_resolution`** on your default branch. Clud Bug auto-resolves its own review threads when fixes land — but that only gates merges when conversation-resolution is required. Init detects the current state via `gh`, prompts to enable (auto-yes with `--accept-all`), and degrades to an advisory message if you lack admin perms / `gh` isn't installed / the branch has no base protection rule. Pass `--no-set-protection` to skip the prompt entirely — for repos that manage branch protection via ruleset or org policy.

## The local review, before you push

Alongside the GitHub Action, `clud-bug init` installs a **local** review surface that runs
inside your Claude Code session on your own subscription — no API key, no per-review bill.

It runs **before a push, not before a commit**. Work in progress is red on purpose, and a
signal that always fires is one nobody reads. A push is also where a block is cheap: the
commit already exists, so refusing costs the publish and nothing else.

`init` writes a git `pre-push` hook that, in this fixed order:

1. **Runs your declared test command** — the mechanical check first. A failure blocks the
   push, and the review does not run: a change with failing tests has its answer already.
2. **Prints the review command** for the exact range you are pushing:
   `npx clud-bug review-prompt --trigger push --range <base>..<head>`. One review of the
   whole range, never one per commit.

The review itself is **advisory** — it never blocks the push, and there is no bypass flag to
learn, because nothing needs bypassing. But the mechanical check is not advisory: a failing
declared command blocks, and so does a **missing or dishonest declaration**. `init` detects
whether your repo has a test suite (test-file conventions, or a real `package.json`
`scripts.test`) and asks for the command up front — it won't finish setup without an answer.
That is what makes the two failure kinds safe to treat differently:

| Suite detected | Declared | Result |
|---|---|---|
| yes | a command | run it — a failure blocks |
| yes | `"none"` | **blocks** — the declaration contradicts the repo |
| yes | nothing | **blocks** — you have tests and aren't running them |
| no | a command | run it — a failure blocks |
| no | `"none"` | passes |
| no | nothing | **blocks** (with the exemption below) |

Only a **repo-config state** blocks. Anything that looks like the *tool* being broken —
no remote, no default branch, no `node` — fails open, says so on stderr, and lets the push
through. A broken gate must never wedge a push; a repo that hasn't said what its tests are is
a different problem, and §6.7 treats it as one.

Declare your test command on your **default branch** (it is read from there, not from your
working tree — so editing it locally changes nothing until it's merged and reviewed):

```bash
clud-bug config set tests "npm test"   # or: clud-bug config set tests none
```

That writes `{ "tests": "npm test" }` into `.claude/skills/.clud-bug.json`. `none` is refused
when the command can see a suite in your working tree — a `package.json` test script, or a file
matching the same patterns the hook greps the base ref for (`tests/`, `*.test.ts`, `test_*.py`,
`*_test.go`, `*_spec.rb`, …). That look is a bounded walk, not a proof: it can still miss a
suite the hook finds, and then the push is what blocks.

A push whose only change is adding or fixing that declaration is always allowed, regardless
of the state it replaces — otherwise the fix could never be pushed. Choosing a surface:

| Flag | Installs |
|---|---|
| `--hook-trigger push` (default) | the git `pre-push` hook above |
| `--hook-trigger commit` | a Claude Code `PostToolUse` hook that reviews each `git commit` / `logmind log` |
| `--hook-trigger both` | both |
| `--no-hooks` | neither — the GitHub Action only |

Git allows one `pre-push` hook. If you already have one, clud-bug preserves it as
`pre-push.clud-bug-chained` and **invokes it first**, honouring its verdict. It is never
overwritten, and if that would be ambiguous, clud-bug declines to install rather than guess.

The hook lives in `.git/hooks`, which is not committed — every fresh clone needs
`clud-bug init` (or `clud-bug update`) again. That's inherent to git hooks, not a choice.

## CLI options

```
npx clud-bug init [options]

  --offline             Skip skills.sh; install only the bundled baseline skills.
  --accept-all,-y       Accept the recommended skill set (and the
                        branch-protection prompt) without prompting.
  --hook-trigger <when> Which local review surface to install:
                        push (default) | commit | both.
  --no-hooks            Install no local review surface (Action only).
  --no-set-protection   Skip the prompt that offers to enable
                        required_conversation_resolution on the default
                        branch. For repos that manage branch protection
                        via ruleset or org policy.
  --commit              git add + commit the generated files when done.
  --help,-h             Show help.
```

## Configuration

Every setting has a name and a command. Nobody needs to open the JSON.

```bash
clud-bug config list                       # every setting, its value, and where that came from
clud-bug config get <key>                  # one value; --json for the whole record
clud-bug config set <key> <value>          # refuses a value the setting cannot take
clud-bug config unset <key>                # back to the documented default
```

```bash
clud-bug config set review.ci_checks '["build","typecheck"]'
clud-bug config set tests "npm test"
```

The same command in a terminal and in a workflow — nothing here reads a TTY, `CI`, or any
agent marker. Exit codes are the contract: `0` done · `1` a file that could not be read or
written (left exactly as it was) · `2` no such setting, with a did-you-mean · `3` a value
outside the domain, with what it can take · `4` refused.

`clud-bug config list` prints the full table. The settings, in short:

| Setting | On disk | Governs |
|---|---|---|
| `review.strict_mode` **humans only** | `strictMode` | whether a critical blocks the merge |
| `review.ci_checks` | `ciChecks` | which CI checks a review reads as evidence |
| `review.trigger` | `reviewTrigger` | local review after a commit, or before a push |
| `review.auto_fix` **humans only** | `autoFix` | whether a reviewer may push a fix, and how many rounds — read by the hosted App; the CLI does not push fixes |
| `review.auto_resolve` | `autoResolve` | whether the reviewer resolves a thread it verified fixed |
| `review.passes` | `reviewPasses` | which passes run, how skills group, which model |
| `review.passes.blocking` **humans only** | `reviewPasses.blocking` | which passes turn the check red |
| `tests` | `tests` | the command run before every push, or `none` |
| `review_context` | `reviewContext` | trusted standing instructions for every review |
| `review.cost_cap_usd` | `perPrCapUsd` | cumulative USD ceiling per PR; unset means none — **not enforced yet** |
| `review.strict_skills` **humans only** | `strictSkills` | skills that get their own required check |
| `review.notary` | `notary` | certify through the notary, or self-attest |
| `design.enabled` · `design.themes` · `design.viewports` | `design.*` | the visual pass and what it renders |
| `design.gate` **humans only** | `design.gate` | whether a design critical blocks the merge |
| `pin_version` | `pinVersion` | pin clud-bug and stop the self-update PRs |
| `excluded_baselines` | `excludedBaselines` | baseline skills you removed and don't want back |

**How a pass picks its model (#268, SPEC §2.4).** Every review is at least one
pass, always — a repo running with no config, no roster, and no skills still
gets the built-in baseline pass; nothing here can skip it, only change which
model runs it. `review.passes`'s `roles` names the roles a pass fans out to
(`Beetle`/`Wasp`/`Mantis` by default). For each role, `clud-bug` checks the
repo's agent roster — every `.claude/agents/<name>.md` whose frontmatter
names + describes a role — for an entry whose `name` **exactly matches**.
Where one exists and pins a `model`, that entry's `model` is what actually
runs the pass; `model` is optional (agent-skills#180), so a match with no
`model` still surfaces below but leaves the role on its configured (or
built-in) model, same as no match at all. A malformed roster file (missing
`name`/`description`, a `tier` field, a name
that doesn't match its filename) never crashes a review — `clud-bug
review-prompt` reports it as a warning and the pass it would have named
falls back the same way. `clud-bug review-prompt` prints which roster file
each pass resolved to, so `git blame` on `.claude/agents/` is also a blame
trail for review behavior.

**Humans only.** A setting that decides whether something *blocks* is a person's to change,
never an agent's (SPEC §1.6). Asked to set one, `clud-bug config` exits `4`, names the section,
and points at the edit a person makes on the default branch. What that buys, exactly:

> This refusal only stops a tool that asks. Nothing stops an agent that writes the file directly — no local check can. What holds instead is the pair SPEC §1.6 names: a gate reads its settings from the pull request's base ref (§6.3), so an edit inside a pull request has no effect on the gate judging it, and the edit is a hunk in a diff a review reads like any other.

Everything else an agent may set — registering a skill it just wrote, declaring the test
command, narrowing a noisy check. That is legitimate work.

## Staying up to date

`clud-bug init` ships a third workflow: `clud-bug-self-update.yml`. Once a week (Mondays 12:00 UTC), it checks npm for a newer `clud-bug` version. If one exists, it runs `clud-bug update` and opens a PR titled `🐛 Clud Bug self-update: vX.Y.Z → vA.B.C`. Custom and skills.sh-installed specimens are never touched — only baseline specimens and the workflow templates get refreshed.

You can also run the update manually:

```bash
clud-bug update
```

To pin a specific version and stop receiving update PRs:

```bash
clud-bug config set pin_version 0.3.0
```

## Auditing the whole repo

PR reviews catch issues entering. Audits catch issues that already crossed the line.

```bash
clud-bug audit                      # walk every tracked file
clud-bug audit --changed-in 7d      # only files touched in the last 7 days
clud-bug audit --since 2026-01-01   # only files touched since a date
clud-bug audit --scope 'src/**/*.ts'  # narrow by glob (repeatable)
```

The CLI prepares an `audits/YYYY-MM-DD.md` stub. For findings, `clud-bug init` also installed `.github/workflows/clud-bug-audit.yml` — go to **Actions → Clud Bug 🐛 Audit → Run workflow**. Clud Bug walks the manifest, appends findings to the same file, opens a PR you can read, act on, then merge or close.

The workflow ships with `workflow_dispatch` only (manual). The cron is in the file, commented — uncomment for weekly audits.

## Strict mode (default since v0.4.0)

Clud Bug runs in **strict mode by default** for new installs. The workflow check fails when Clud Bug flags a critical issue (bug, security, performance, missing test coverage) — green means clean, red means the bot found something to address. Add `clud-bug-review` to your branch protection's required status checks and merging is blocked until findings are addressed.

`clud-bug init` writes `{ "strictMode": true }` to `.claude/skills/.clud-bug.json`. To opt out into advisory mode (the bot still reviews; the check stays green regardless of findings), set `strictMode: false`:

```json
{ "strictMode": false, ... }
```

The toggle takes effect on PRs opened *after* the new value lands on the base branch (the gate reads the manifest from the base ref so PRs can't disable strict on themselves).

**Existing installs upgrading to v0.4.0:** the new default only fires on fresh installs (manifests that have never been touched by `init` or `update`). Existing repos — including v0.3.x advisory installs that never set `strictMode` — keep their prior behavior on re-init. To enable strict mode in an existing repo, set `"strictMode": true` in `.claude/skills/.clud-bug.json` by hand: `clud-bug config set review.strict_mode` refuses, because whether a critical blocks the merge is a person's call, not a tool's.

## Notary (default-on since Phase ZP2)

Clud Bug is a **notary**: a green `clud-bug-review` check is meant to be *certified* against the diff, not merely self-asserted. In **local max mode** (the `clud-bug review-prompt` recipe running inside a Claude Code session), a PR-trigger review now certifies via the hosted notary at `https://app.cludbug.dev` **by default** — no setup required.

When notarized, the session writes its findings as an attestation bundle and submits it with:

```bash
clud-bug post-check-run --sha "$(git rev-parse HEAD)" --bundle bundle.json
```

Clud Bug re-checks the bundle locally (coverage, grounding, internal consistency), then the notary independently re-validates it against GitHub's ground truth before issuing the `clud-bug-review` check — so the check reflects what actually happened, not just what the agent claims happened.

**Opting out:** run `clud-bug config set review.notary false` and local max mode falls back to a labeled **self-attested** check (a local signal, not independent verification) via:

```bash
clud-bug post-check-run --sha "$(git rev-parse HEAD)" --verdict <clean|critical|unverified> --critical-count <N> --source local
```

```json
{ "notary": false, ... }
```

**Overriding the origin:** set `CLUD_BUG_NOTARY_URL` to point at a staging or self-hosted notary instead of the production default. It's ignored when the repo has opted out (`notary: false` always wins).

Free tier / no App install: submitting a bundle to a notary you're not entitled to falls back automatically to the same labeled self-attested check — the review is never blocked, it just isn't independently certified.

An unreachable notary (a network error, a timeout, or a 5xx — including the `503 { retryable: true }` the App returns when it can't reach GitHub's own ground truth) is retried a few times with backoff and only then falls back to that same self-attested check, printing why; only a notary that actually answers and refuses (a 4xx, e.g. a stale PR head) blocks with no check posted at all — failing to answer is never treated as a refusal.

### Harness attestation — the record of which reasoners actually ran

A review is only worth the distance between reviewer and author. Claiming that distance needs
evidence, and the evidence can't come from the reviewing agent's own say-so. So `clud-bug init`
registers two **Claude Code hooks** in your repo's committed `.claude/settings.json`:

| Event | Matcher | What it records |
|---|---|---|
| `PostToolUse` | `Agent` | the harness's id for the subagent, the role, the **resolved** model, the effort level, the dispatching tool call, and a lens label |
| `SubagentStop` | `clud-bug-reviewer` | that the same subagent id finished |

Both rows are written to `<git-common-dir>/clud-bug-attest.jsonl` — outside the work tree, because
a record named for a commit cannot live inside it. Neither hook makes a network call, neither can
block or slow your session, and **the prompt text is never recorded** (only a digest of it): a
verbatim review prompt publishes the strategy an adversarial pass depends on, and can carry quoted
source out of the repository.

An attestation is the **pair**, joined on the agent id. A dispatch row alone says a reviewer was
launched; only a matching completion says one ran to the end. `clud-bug post-check-run` re-derives
the field from that store at submit time and discards whatever the review artifact carried — a
record handed over by the party being checked is not evidence about that party.
A notary re-derives nothing from it beyond what the committed registration independently supports.

Two honest limits. Its force is *tamper-evidence, not tamper-proofness* — and the two halves of
that differ: the record file lives outside the work tree, so a fabricated row leaves no trace in
any diff. What is tamper-evident is the **registration** — but only when it is actually
**committed**: weakening or deleting a committed hook is a visible hunk in the diff under review,
but a `.gitignore`d `.claude/` (or a `cwd` that isn't inside a git repository at all) commits
nothing, so there is no diff for a reviewer to see. `clud-bug init`/`update` check this — with
`git check-ignore` on both `.claude/settings.json` and `.claude/agents/clud-bug-reviewer.md`, right
after writing them — and print a loud warning naming the offending file when the registration can't
be committed from here; the bundle a review submits also carries `registration: 'uncommittable'` in
that case, so a notary can see it too. Absent that warning, the claim also establishes only that a
distinct reasoner ran — it says nothing about who the operator is.

`clud-bug update` retrofits both hooks and the `.claude/agents/clud-bug-reviewer.md` subagent
definition onto an existing install, and runs the same committability check.

## Bot-authored PRs (Dependabot, Renovate, fork PRs)

GitHub deliberately doesn't pass repository secrets to workflows triggered by bot-authored PRs (`dependabot[bot]`, `renovate[bot]`) or PRs from forks. The action can't authenticate against Anthropic, so Clud Bug can't review.

Rather than failing red (wrong signal), the workflow detects this case, posts a one-line advisory comment to the PR explaining the skip, and exits 0. The check stays green; the comment makes the skip visible. Reviews are your responsibility on those PRs.

To enable real reviews on Dependabot PRs, [add ANTHROPIC_API_KEY to Dependabot's secret scope](https://docs.github.com/en/code-security/dependabot/working-with-dependabot/configuring-access-to-private-registries-for-dependabot).

## How skills shape reviews

Skills aren't background reading material for the bot — they're rules with authority. The workflow prompt now requires Clud Bug to:

1. **Cite the skill by name** when applying its guidance: e.g. `[evidence-based-review]: this claim isn't anchored to a line`.
2. **End every review with a footer** listing which skills shaped the findings: `Skills referenced: [critical-issues-only, next-best-practices, my-team-rules]`.

The footer is your audit trail. If a review's footer is `[none]`, either the bot found nothing relevant in your installed skills (and should explain why), or your skill set isn't covering the kinds of changes you actually ship — a signal to add or write new specimens.

`clud-bug init` warns when it would install only baseline specimens. Pair with at least one project-aware skill from skills.sh, or your own — that's where the wedge over stock Claude review comes from.

## Managing skills

After `init`, four commands let you evolve the skill set without re-running the whole setup:

```bash
clud-bug list                                       # show what's installed
clud-bug add vercel-labs/skills/next-best-practices # install one from skills.sh
clud-bug remove next-best-practices                 # uninstall (refuses custom skills)
clud-bug refresh                                    # re-query skills.sh, diff vs installed
```

Skills are tracked in `.claude/skills/.clud-bug.json` (a small manifest). Anything in `.claude/skills/` that *isn't* in the manifest is treated as your custom work and never modified by `clud-bug` commands.

The manifest's `usage[<slug>].citations` counter is emitted in the [protocol SPEC §1.12.1](https://github.com/thrillmade/protocol) shape and is consumed by the [agent-skills](https://github.com/thrillmade/agent-skills) skill census as its "which skills actually fire in review" signal.

## Adding your own skills

Drop any `.md` file into `.claude/skills/<your-skill>/SKILL.md` — Claude Code auto-discovers it on the next PR. Same format as skills from skills.sh:

```markdown
---
name: my-team-rules
description: One-line description of what this skill teaches the reviewer.
---

# My team rules

Rules go here. Be specific, cite examples, explain the why.
```

This is how you encode your team's PR-review discipline (e.g. "always check for SQL injection in `db/queries/`", "API responses must include error codes from `lib/errors.ts`").

### Size and scope

The reviewer reads a skill's `SKILL.md` body — and only `SKILL.md`. A `references/` subdirectory alongside it is never read into the review prompt (clud-bug#305), so moving prose there defers it from your own reading, not from the reviewer's: anything the review must act on belongs directly in `SKILL.md`.

The body is capped at `DEFAULT_MAX_SKILL_BYTES` (8192 bytes — `src/core/prompt-builder.ts`), matching the [protocol SPEC's](https://github.com/thrillmade/protocol) 8 KiB recommendation. That's the one number: the workflow templates render their `MAX_SKILL_BYTES` env var from this same constant rather than stating an independent figure (clud-bug#301), so a skill sized against the documented cap is sized against what the templates actually ship. A skill over the cap is truncated with a marker the model sees, not silently dropped.

## Why this works (and why the original `claude-code-action` install often doesn't)

`anthropics/claude-code-action@v1` is the underlying engine — clud-bug just configures it correctly. Two things people commonly miss when wiring it themselves:

- **`gh pr comment` is disabled by default.** Without `--allowedTools` whitelisting it, Claude runs, thinks, and exits silently. clud-bug's generated workflow includes the right allowlist — and every post site routes through one `upsert_review_comment` helper (identity + `<!-- written-by: ... -->` marker, `--paginate`d comment search), so a PR gets **one** review comment, edited in place on every push — including a busy PR carrying 100+ other comments — never a fresh one stacked on top (SPEC 2.0 §4.3).
- **Skills are not auto-loaded from anywhere.** If you don't ship `.claude/skills/*` in your repo, Claude reviews with zero project context. clud-bug installs a curated set so the review is actually project-aware — and the allowlist documents the intended capped read recipe, `Bash(head -c 8192 .claude/skills/*/SKILL.md)` (the cap named in the grant itself, not a `Bash(head:*)` wildcard the model could hand any byte count to) and drops the grants that were pure dead weight next to it — the uncapped `Bash(cat .claude/skills/*/SKILL.md)` and `Bash(git show:*)` (clud-bug#332). None of that binds `MAX_SKILL_BYTES`, though: `head` and `cat` are Claude Code built-in read-only commands that run with no permission check at all, and the allowlist's own `Bash(git diff:*)` / `Bash(gh api repos/:*)` grants (kept for diff-fetching) can read the same skill file's full bytes by a different route — `--allowedTools` cannot cap or block any of it, on this or any other pattern (see [Claude Code docs, "Read-only commands"](https://code.claude.com/docs/en/permissions)). What actually binds a byte cap is truncating what the model is *given* before it gets a shell at all — the hosted App's `buildReviewPrompt` does this for its own path; this workflow path doesn't, and #332 stays open for that.
- **The `clud-bug` CLI the workflow invokes is resolved from OUTSIDE your checkout.** Every generated workflow (including the fork-notice job, which has no checkout at all) installs the pinned, published package into `$RUNNER_TEMP` before checking out the PR, then calls it by absolute path — so a PR cannot ship its own `node_modules/clud-bug` and have the review run that code instead of the real CLI (SPEC 2.0 §6.3).
- **The strict-mode gate's own comment search paginates.** A single windowed fetch could lose the bot's own review comment on a PR busy enough to carry 100+ other comments, reporting "no review found" and passing a PR with real critical findings. The gate walks every page and selects by identity alone — never the `<!-- written-by: ... -->` marker the comment helper stamps, since the gate's own documented default `bot-login` (`claude[bot]`, third-party `anthropics/claude-code-action`) never stamps one, and requiring it would fail the gate open under that default — never by how recently a comment happened to be created relative to everything else on the PR.

## Fork PR caveat ⚠️

GitHub does **not** pass repo secrets (including `ANTHROPIC_API_KEY`) to workflows triggered by PRs from forks. By default, `pull_request` workflows on fork PRs will run with no API key and produce no comment.

If you want clud-bug to review fork PRs too, you have two options:

1. **Maintainer re-pushes the branch** to your repo as a non-fork branch, and the review runs.
2. **Switch the trigger to `pull_request_target`** (advanced) — this gives the workflow access to secrets but runs against the *base* ref, not the PR's code. To safely review the PR's actual code, follow [`anthropics/claude-code-action` security.md](https://github.com/anthropics/claude-code-action/blob/main/docs/security.md): check out the PR head into a **subdirectory** (not the workspace root) and pass it via `--add-dir`. Skipping this is a code-execution risk.

Concretely, the safe shape:

```yaml
on:
  pull_request_target:
    types: [opened, synchronize]

jobs:
  clud-bug-review:
    steps:
      - uses: actions/checkout@v6  # base ref — trusted
      - uses: actions/checkout@v6  # PR head — UNTRUSTED, into a subdir
        with:
          ref: ${{ github.event.pull_request.head.sha }}
          path: pr-head
      - uses: anthropics/claude-code-action@v1
        with:
          claude_args: --add-dir pr-head
          # ... rest of args
```

The key invariant: the base checkout (with secrets in scope) lives at the workspace root; the PR head (untrusted user code) only ever lives in a subdirectory the action explicitly opts into via `--add-dir`. Any deviation — checking out the PR head at the root, running `npm install` from the subdir, etc. — re-opens the code-execution risk.

clud-bug's generated workflow uses `pull_request` (not `pull_request_target`) by default. If you understand the trade-offs and want to handle fork PRs, edit the trigger yourself using the shape above.

## When you edit the workflow

> **TL;DR:** if you see `App token exchange failed: Workflow validation failed (401)` on a PR that edits a clud-bug workflow file, that's **expected and protective** — not a bug in your PR. Read on.

clud-bug uses [`anthropics/claude-code-action`](https://github.com/anthropics/claude-code-action), which **refuses to run when the PR being reviewed modifies the action's own workflow file**. That's a security guard: without it, a PR could neuter the reviewer or exfiltrate secrets via prompt injection in the workflow file itself.

### What you'll see

When you push a PR that touches `.github/workflows/clud-bug-review.yml` (or any other clud-bug workflow):

- The `clud-bug-review` check fails with `App token exchange failed: 401 Unauthorized — Workflow validation failed. The workflow file must exist and have identical content to the version on the repository's default branch.`
- You'll get a GitHub email titled something like **"[thrillmade/your-repo] Run failed: Clud Bug 🐛 Crawls Your Code — `<branch-name>`"** — same wording for every workflow failure, so it doesn't visually distinguish "this is the expected self-mod guard" from "real failure."

### How to merge

If the PR contains **only** workflow edits, this is the expected path:

1. A maintainer reviews the diff directly (the bot can't).
2. Merge via admin override (`gh pr merge --admin` or the "Merge without waiting for requirements" button) — the failing `clud-bug-review` check is the bot refusing to review *itself*, not a real defect.
3. Subsequent PRs on the new workflow work normally — the validation gate compares against `main`, so once your edit is on `main`, the gate passes.

If the PR contains workflow edits **mixed with other code changes**, split them. The bot can't review either half while the workflow edit is in the diff, so any real findings get masked.

### The helper command

`clud-bug edit-workflow` packages the workflow change into a clean PR for you, refusing to run if your working tree has any non-workflow changes:

```bash
# Edit .github/workflows/clud-bug-*.yml as you like, then:
clud-bug edit-workflow
```

This keeps the merge ceremony scoped to just the workflow edit.

## Verifying it works

After install:

1. Confirm `ANTHROPIC_API_KEY` secret is set on the repo.
2. Open a throwaway PR with an obvious bug (e.g. `const x = null; x.foo()`).
3. Within ~2 min, Clud Bug should post a comment flagging it.
4. If no comment: check the **Actions** tab logs. Look for `gh pr comment` invocations and any "Resource not accessible by integration" errors (usually a permissions issue or a fork PR).

### Reading a review

Every Clud Bug review opens with a status line that tells you exactly what changed since the previous pass — particularly useful on re-review after you push a fix:

```
## 🐛 Clud Bug review

**This round:** 0 critical · 1 minor · 3 resolved from prior · 0 still open

### Findings
…
```

- **critical** — new critical findings in this review (these are what strict mode gates on)
- **minor** — non-critical findings (suggestions / nits)
- **resolved from prior** — prior unresolved threads the bot just cleared because it verified your fix in the diff
- **still open** — prior threads whose issue is still standing

Same format every time; zero values are always present so the line is easy to scan and parse.

### Auto-resolving review threads (optional PAT)

When you push a fix, Clud Bug re-checks each open review thread and, if it verifies the fix
landed, posts a **✅ Verified fixed** reply on that thread.

**Closing the thread automatically is optional.** GitHub doesn't let the built-in Actions
`GITHUB_TOKEN` resolve review threads, so by default Clud Bug posts the "verified fixed"
reply and you click **Resolve conversation** to dismiss it — no errors, nothing fails.

To have Clud Bug close verified threads for you (matching the hosted App):

1. Create a **fine-grained personal access token** scoped to this repo with **Pull
   requests: write**.
2. Add it as a repository secret named **`CLUD_BUG_RESOLVE_PAT`** (Settings → Secrets and
   variables → Actions → New repository secret).

The next fix-push then auto-closes verified threads. Without the secret everything still
works; threads just wait for a manual Resolve. The reply is idempotent — re-pushes that
don't change the code won't re-post, so the thread never gets spammed.

## Manual install (advanced)

If you don't want to use the CLI, you can install a generic workflow by hand:

```bash
mkdir -p .github/workflows
curl -o .github/workflows/clud-bug-review.yml \
  https://raw.githubusercontent.com/thrillmade/clud-bug/main/templates/workflow.yml.tmpl
# Edit {{PROJECT_DESCRIPTION}} and {{LANGUAGE_HINTS}} placeholders by hand.
```

The CLI does this for you, plus skill curation.

## Does it catch anything? — the planted-defect benchmark

<!-- BEGIN benchmark-score -->
<!-- Generated by scripts/render-benchmark.mjs from benchmark/results/latest.json. Do not edit by hand. -->

**Planted-defect benchmark — regression corpus.** On the 20-scenario committed corpus (model unrecorded, effort unrecorded, recipe unrecorded, manual panel (pre-automation)), clud-bug caught 14/14 planted defects (100%) and false-flagged 0 of 6 clean decoys. Run 2026-07-03: spend not metered. This corpus is public and fixed, so the reviewer may have seen it — it measures regression, not liveness; SPEC 2.0 §8.2's generated planted-defect test is tracked separately. Per-defect table: benchmark/results/latest.json.

_The recipe that produced this score was not recorded, so it cannot be matched to the one shipping today — read it as a historical measurement, not a reproducible claim._

<!-- END benchmark-score -->

The corpus, the answer keys and the runner are in [`benchmark/`](benchmark/);
`.github/workflows/benchmark.yml` re-scores it on a schedule and opens a PR with
the result, so the number above is whatever the last run measured rather than a
number anyone typed.

## Contributing

Pull requests welcome. If you're adding a new detector for a language ecosystem, put it in `lib/detect.js` and add a fixture-based test in `test/detect.test.js`.

```bash
npm test          # node:test, no runtime deps
```

## License

MIT.

---

## Part of the thrillmade SkDD toolchain

[Skills-Driven Development](https://zakelfassi.com/skdd-skills-driven-development) (Zak Elfassi's methodology) gives you the loop; the thrillmade toolchain ships the parts:

- **[logmind](https://github.com/thrillmade/logmind)** — the *why* behind every change (decision logging as commit primitive); skill-creation + testing + auditing
- **[clud-bug](https://github.com/thrillmade/clud-bug)** — skill-driven PR review at gate time; every finding cites the skill that motivated it
- **[agent-skills](https://github.com/thrillmade/agent-skills)** — public catalog of reusable skills
- **[skills.sh](https://skills.sh)** — skill discovery + install

End-to-end agentic auto dev: write skills first → log the *why* → run them against PRs → iterate based on usage. The tools work independently; better together.
