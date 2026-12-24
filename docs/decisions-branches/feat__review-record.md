← back to [docs/timeline.md](../timeline.md)

## 2026-12-23 23:40 - clud-bug says what to review and saves the answer, and does no reviewing of its own

**Reasoning:** Tested on 4 past changes: its own review instructions found the same 7 of 8 known problems as the reviewer role, so the longer ones go. What no other tool did is prove that the exact commit was reviewed by an agent that didn't build it. A hook saves that from the agent's own transcript, so the chat can't retell it

**Alternatives considered:** Keep the hosted certifying service: work reviewed on this machine would still depend on a paid server, Let the chat write down the result: it was the builder, and in an earlier trial the record named the wrong commit

**Implications:**
- The 4 new files in src/ replace src/cli and src/core, which are deleted once landing works too

---

