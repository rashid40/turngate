# Repository rulesets

These JSON files are the source of truth for branch and tag protection.
Import them in **Settings → Rules → Rulesets → New ruleset → Import a ruleset**.

| File | What it enforces |
|---|---|
| `main.json` | `main` only changes through a pull request. 1 approval from a code owner (`@rashid40`), approval after the last push, all review threads resolved, branch up to date, squash merge only, linear history, no force pushes or deletion. Required checks: tests, dist check, CodeQL. |
| `tags.json` | Release tags `vX.Y.Z` can't be moved or deleted (only the maintainer can bypass). The major tag (`v1`) is not covered, so the release workflow can move it. |

**Bypass:** repository admins can merge a pull request without a second
person's approval (`bypass_mode: pull_request`), because GitHub doesn't let
you approve your own PR. They still can't push to `main` directly. Everyone
else needs a code owner's approval.
