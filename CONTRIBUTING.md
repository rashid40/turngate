# Contributing

Thanks for helping! Small, focused PRs are easiest to review.

## Setup

```bash
nvm use            # Node 24, from .nvmrc
npm ci
npm run all        # lint, typecheck, tests, build
```

## Layout

| Path | What it is |
|---|---|
| `src/decide.ts` | The decision rule. Pure function, no I/O. Most changes start here. |
| `src/run.ts` | Gathers facts from GitHub, calls `decide`, posts the status and the PR comment. |
| `src/github.ts` | The small GitHub API interface and helpers. |
| `src/octokit.ts` | The real implementation of that interface. |
| `src/comment.ts` | The single PR comment TurnGate keeps up to date. |
| `src/report.ts` | Report step: turns `job.status` into the final status. |
| `dist/` | The bundled action. **Rebuild and commit it** with `npm run build`. |

## Rules

- Every behaviour change needs a test. Coverage must stay above the thresholds in `vitest.config.ts`.
- Commit `dist/` together with the source change. CI fails if they differ.
- Pin any new third-party action in workflows to a full commit SHA.
- `main` is protected: changes go through a pull request and need a maintainer's approval.

## Releasing (maintainers)

1. Bump `version` in `package.json` (semver: breaking = major, feature = minor, fix = patch) in a PR and merge it.
2. On GitHub, **Releases → Draft a new release**, create tag `vX.Y.Z` from `main`, click **Generate release notes**, publish.
3. The Release workflow checks the build and moves the major tag (for example `v1`) to the new release.
4. To list it on the Marketplace, tick **Publish this Action to the GitHub Marketplace** when drafting the release.
