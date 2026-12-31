← back to [docs/timeline.md](../timeline.md)

## 2026-12-24 01:28 - The old clud-bug is out: 2.0.0 is the small local tool

**Reasoning:** The hosted reviews, the bundled skills, and 20 old commands were parked, and keeping them meant 23,000 lines that nothing uses

**Alternatives considered:** Keep the old commands beside the new ones for a release: they call paid models and GitHub workflows the owner has parked, and the last version with them stays on the branch parked/hosted, Publish the small tool under a new name: the name is known and next stays on 0.7.0-rc.27 for old hooks

**Implications:**
- Anyone on 0.6.34 has to delete 2 scheduled workflows; the changelog says which. Node 22.12 is the lowest version, because the test runner needs it and Node 20 has reached its end

---

