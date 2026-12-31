← back to [docs/timeline.md](../timeline.md)

## 2026-12-30 23:08 - logmind's weekly updater is gone

**Reasoning:** It reads its version from 2 workflows that #398 deleted, so once that reaches main it could only skip. Its notice also says to run logmind init, which brings back everything #398 took out. 19 of its last 20 weekly runs had failed

**Alternatives considered:** Turn it off and leave the file: the next person to turn it on gets the old setup back

**Implications:**
- Its schedule runs from main, so it's also turned off on GitHub until this is released
- A new logmind comes in by hand, when someone wants it
- The workflow lint reads every workflow, so a new one can't be left out of a list

---

