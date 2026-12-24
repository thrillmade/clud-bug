# AGENTS.md

This is the canonical instruction file for AI coding agents working in this
repository. Tools that understand `AGENTS.md` (Cursor, Codex, Windsurf,
Claude Code, Cline, Continue, Aider, ...) read this file directly. Per-tool
files like `CLAUDE.md` or `.cursorrules` are stubs that point here so the
guidance lives in one place.

<!-- logmind-start -->
<!-- logmind-block-version: v7-pointer -->
## Decision logging — `logmind log` is the commit primitive

**`logmind log` replaces `git add` + `git commit` + `git push` for any change that carries a decision** — do not run those git commands directly.

```bash
logmind log "summary" -r "why" -a "alternative" -i "implication"
```

This project uses [logmind](https://logmind.dev). What counts as a decision, branch routing, `--stage scoped` for unrelated WIP, `logmind doctor`, and the required-reading list ([`docs/timeline.md`](docs/timeline.md), [`docs/decisions.md`](docs/decisions.md), [`docs/file-structure.md`](docs/file-structure.md), `docs/decisions-branches/<branch>.md`) all live in the **`logmind` agent skill** at https://github.com/thrillmade/agent-skills/tree/main/skills/logmind.
<!-- logmind-end -->

## Project Overview

clud-bug checks that work landing on a shared branch was reviewed by an agent that didn't build it. [README.md](README.md) introduces it. [docs/review-record.md](docs/review-record.md) owns how it works.

`src/*.ts` is the tool and starts at `src/main.ts`. `bin/clud-bug.js` runs the build in `dist/`. `test/small-*` are its tests. `site/` is the website.

## Development Commands

- `scripts/check.sh` runs every check, here and on GitHub.
- `npm run build`, then `npm test`. The tests run `dist/`, so build first.

## Read the thread, not the issue body

An issue's body can be out of date. Read all of its comments before you build from it.
