# Decisions — fix/refused-answer-reasons

## 2026-12-25 21:26 - A damaged or unprintable record says so, and never closes or passes anything by itself

**Reasoning:** A brief printed with half an emoji changed on the way to the reviewer, so no look could answer it. A damaged file gave a raw error or "undefined". The reason shown for a refused reviewer was the first one, not the latest.

**Alternatives considered:** Replace half an emoji with a placeholder character, which hides what was said; skip a damaged brief, which would drop what its review holds; keep the latest refused answer in place of the first

**Implications:**
- A brief shows half an emoji as its \u code
- A damaged brief stops every command that reads the reviews, until the file is deleted
- The latest refusal's reason is saved in a small file of its own; the first refused answer stays as it was

---

## 2026-12-25 22:36 - A look also shows what the landing branch changed, a fetch touches only origin's copies, and a clone that can't tell asks GitHub

**Reasoning:** People tried to break 2.0.0 before its release. A conflict settled with our own side undid landed work, and no brief showed it. The pruning fetch deleted local tags, notes, and unpushed branches under some git settings. A clone without the settings let merges and pushes to `dev` through. `git push origin <branch>` could move `dev` through the branch's upstream. A reviewed fix that was never pushed led `land` in a circle.

**Alternatives considered:** Compare with the newest landing branch in place of the one last merged in, which would ask for a new look each time something else lands; ask GitHub about every push, which costs a call in projects without clud-bug; fetch a shallow clone's whole history, which may be a very large download

**Implications:**
- `review` and `land` work out the file lists with 1 function, and a brief has a second list, `landed`
- That function also says when a change needs no review: its lists are empty and landing it alters nothing. Asking 1 merge base let a change that undid landed work in, when the change and `dev` had merged each other
- A reason, too, is measured from every merge base. A settings file mends a broken one only if it differs from the copy at every one
- 1 fetch for all 4 commands, which brings every branch in a clone of 1 branch too. `review` goes on when it fails, and `land` then takes 1 more look
- In a project without clud-bug, a merge or a push to `dev` now asks GitHub, and other pushes don't. When GitHub can't be asked both pass, or merges would stop in projects that never used clud-bug
- A reviewed commit that was never pushed is named before the other reasons, not in place of them, and not to be pushed while a blocking finding is open there
- A later readable answer that says something blocks holds the landing
- Records are found with 1 git command for each run

---
