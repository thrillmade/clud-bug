# AGENTS.md

This is the canonical instruction file for AI coding agents working in this
repository. Tools that understand `AGENTS.md` (Cursor, Codex, Windsurf,
Claude Code, Cline, Continue, Aider, ...) read this file directly. Per-tool
files like `CLAUDE.md` or `.cursorrules` are stubs that point here so the
guidance lives in one place.

## How work lands here

Finished work goes into `dev`, through clud-bug itself. When a piece is finished and committed, `clud-bug review` prints the briefs. Send each one whole to its own `reviewer` agent, fix what blocks, and run `clud-bug land <pull request>`. [docs/review-record.md](docs/review-record.md) has the rest. Only the owner merges into `main`.

## Say why

A change that decides something says why, in `docs/decisions-branches/<branch>.md`: what was decided, the reason, what else was considered, and what follows from it. [logmind](https://logmind.dev) writes the entry:

```bash
logmind log --no-commit --no-interactive "what" -r "why" -a "what else was considered" -i "what follows"
```

Commit that file by name, with your own files. Without `--no-commit`, logmind commits every changed file in the folder. `logmind timeline --full` prints the history. `logmind log` also warns about links to `docs/timeline.md`, a page that's gone. Ignore those.

## Project Overview

clud-bug checks that work landing on a shared branch was reviewed by an agent that didn't build it. [README.md](README.md) introduces it. [docs/review-record.md](docs/review-record.md) owns how it works.

`src/*.ts` is the tool and starts at `src/main.ts`. `bin/clud-bug.js` runs the build in `dist/`. `test/small-*` are its tests. `site/` is the website.

## Development Commands

- `scripts/check.sh` runs every check, here and on GitHub.
- `npm run build`, then `npm test`. The tests run `dist/`, so build first.

## Read the thread, not the issue body

An issue's body can be out of date. Read all of its comments before you build from it.
