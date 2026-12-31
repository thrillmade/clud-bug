← back to [docs/timeline.md](../timeline.md)

## 2026-12-24 16:33 - Fixes from the review of the whole 2.0.0 release

**Reasoning:** A repository whose landing branch isn't `dev` couldn't be switched on, a merge or push held in a variable passed the hook, a slow fetch failed with no reason, and a tag on any commit could publish.

**Alternatives considered:** For the switch-on, trusting any change that names its own target: a change could then pick the branch that judges it. Refusing every variable the hook can't read: ordinary commands would be refused, and a hook that does that gets turned off.

**Implications:**
- A change can name the landing branch only where no branch is one yet, and it takes 2 reviewers.
- Where a command says push or merge, a program that is all 1 unread variable is now refused.
- A fetch gets 5 minutes. The other git commands keep 20 seconds, inside the hook's 30.
- A release is tagged on a commit that is on `main`.
