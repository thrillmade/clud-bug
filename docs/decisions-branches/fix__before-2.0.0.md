← back to [docs/timeline.md](../timeline.md)

## 2026-12-24 09:53 - A blocking finding in an answer clud-bug refuses still holds the change

**Reasoning:** A reviewer's answer can be refused for its shape and still name a serious bug. A fresh clean review used to land the change with that bug never shown.

**Alternatives considered:** Refuse to land while any refused answer exists: an agent that wrote nothing useful would lock a change for good

**Implications:**
- A look may ask about earlier findings with no new change, so a late finding that is already fixed can be closed.

---

## 2026-12-24 - A refused answer that says something blocks is held whole

**Reasoning:** Reading findings out of a broken answer could not be made safe: a slip in one part hid another, or made 2 different answers look the same.

**Alternatives considered:** Read what parses, count the mentions of blocking, and hold an excerpt of the rest: it still lost findings.

**Implications:**
- Findings are never read out of a refused answer. Each one is saved on its own and is 1 open item if its text says something blocks, until a look at the whole text or the owner closes it.
- It errs toward holding: an answer that only uses the word costs 1 look.

---
