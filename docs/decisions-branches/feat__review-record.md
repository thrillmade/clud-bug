← back to [docs/timeline.md](../timeline.md)

## 2026-12-23 23:40 - clud-bug says what to review and saves the answer, and does no reviewing of its own

**Reasoning:** Tested on 4 past changes: its own review instructions found the same 7 of 8 known problems as the reviewer role, so the longer ones go. What no other tool did is prove that the exact commit was reviewed by an agent that didn't build it. A hook saves that from the agent's own transcript, so the chat can't retell it

**Alternatives considered:** Keep the hosted certifying service: work reviewed on this machine would still depend on a paid server, Let the chat write down the result: it was the builder, and in an earlier trial the record named the wrong commit

**Implications:**
- The 4 new files in src/ replace src/cli and src/core, which are deleted once landing works too

---

## 2026-12-24 00:53 - Merges to the landing branch go through clud-bug land, and a hook refuses the other ways in

**Reasoning:** A record nobody has to look at gets skipped. land works everything out again from the change and the saved answers, so a brief or a chat can't talk it into a merge. The hook was run over 260 real commands: every merge and every push to dev was caught, and none was missed

**Alternatives considered:** A required check on GitHub: it needs a server, and it can't see which agent did the review, Reading inside shell commands to see whether a reviewer changed the code: on 88 real reviews it would have refused 12 honest ones

**Implications:**
- The hook goes in ~/.claude/settings.json once, and stays silent in any repository without a since setting

---

## 2026-12-24 01:27 - A blocking finding stays open until its own chain closes it, and land reads every check run

**Reasoning:** Two reviews showed that land could merge past a blocking finding when a later commit got a fresh clean review, and past a failed or queued check that a passing run of the same name hid

**Alternatives considered:** Close a finding when any later review comes back clean: a reviewer who was never told about it can't say it's fixed

**Implications:**
- land asks gh pr checks as well as the rollup, waits 20 seconds when GitHub lists no checks, and refuses a change that would break the settings file

---

