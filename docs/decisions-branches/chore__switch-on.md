← back to [docs/timeline.md](../timeline.md)

## 2026-12-26 02:20 - clud-bug lands its own work, and the generated pages are gone

**Reasoning:** 2.0.0 checks that another agent reviewed a change before it lands, so this repository should use it. The bot that rewrote docs/timeline.md pushed a commit onto each branch after its review, so the reviewed commit was never the one that landed. The link check downloaded logmind on every run and failed when GitHub refused. The decision check only looked for a changed decision file, and clud-bug's first brief now asks for a missing reason

**Alternatives considered:** Keep the pages and teach clud-bug to skip the bot's commit: another exception to get wrong, for a page nobody opens, Keep the decision check: clud-bug's reviewer now asks why when a change has no entry

**Implications:**
- logmind timeline prints the history from the decision files, which all stay
- Nothing checks the links between docs until a check of our own does
- Decision files still link to docs/timeline.md, new ones included, because logmind 1.2.0 writes that line. Those links stay as they are, and logmind log warns about them until 2.0
- A change to clud-bug's own code, its tests, its scripts, or package.json still takes 2 reviewers, as the settings file says

---

