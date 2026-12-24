← back to [docs/timeline.md](../timeline.md)

## 2026-12-24 09:53 - A blocking finding in an answer clud-bug refuses still holds the change

**Reasoning:** A reviewer's answer can be refused for its shape and still name a serious bug. A fresh clean review used to land the change with that bug never shown.

**Alternatives considered:** Refuse to land while any refused answer exists: an agent that wrote nothing useful would lock a change for good

**Implications:**
- land reads findings out of refused answers. A look may ask about earlier findings with no new change, so a late finding that is already fixed can be closed.

---

