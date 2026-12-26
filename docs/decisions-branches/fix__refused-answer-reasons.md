# Decisions — fix/refused-answer-reasons

## 2026-12-25 21:26 - A damaged or unprintable record says so, and never closes or passes anything by itself

**Reasoning:** A brief printed with half an emoji changed on the way to the reviewer, so no look could answer it. A damaged file gave a raw error or "undefined". The reason shown for a refused reviewer was the first one, not the latest.

**Alternatives considered:** Replace half an emoji with a placeholder character, which hides what was said; skip a damaged brief, which would drop what its review holds; keep the latest refused answer in place of the first

**Implications:**
- A brief shows half an emoji as its \u code
- A damaged brief stops every command that reads the reviews, until the file is deleted
- The latest refusal's reason is saved in a small file of its own; the first refused answer stays as it was

---
