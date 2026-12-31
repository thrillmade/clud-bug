← back to [docs/timeline.md](../timeline.md)

## 2026-12-23 23:05 - One script is the full check, and the job named ci runs it

**Reasoning:** An organization rule requires a check named ci on dev, and no job had that name, so nothing could merge. The steps also lived only in the workflow file, so nobody could run the same thing on a laptop

**Alternatives considered:** Add a ci job that waits for the 3 old jobs: it only repeats their answer, needs if: always() to avoid being skipped, and still can't be run on a laptop

**Implications:**
- New checks go in scripts/check.sh, not in the workflow

---

