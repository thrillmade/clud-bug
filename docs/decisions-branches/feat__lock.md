## 2026-12-31 14:38 - Add clud-bug lock, which puts the 2 hooks where a person's own settings can't turn them off

**Reasoning:** The hooks refuse a push or a merge that skips review. In a person's own settings, any agent running as them could take the hooks out. Claude Code's managed settings take root to change.

**Alternatives considered:** Print the file and let people copy it themselves: a long command broke in half when it was pasted, Write managed-settings.json: a company or another tool may own that file, so lock writes its own file beside it, Add an unlock command: an agent could run it, so undoing it is a sudo rm that a person types

**Implications:**
- It keeps the hooks in place, not the clud-bug program they run, which an agent can still change
- On an account without clud-bug, every push and merge in Claude Code is refused
- It says "not locked" and fails where another managed file could be changed without root, because that file could turn every hook off
- On WSL an agent can get root with no password, so there it says so

---

