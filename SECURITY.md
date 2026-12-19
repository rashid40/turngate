# Security policy

## Supported versions

Only the latest major version (currently `v1`) receives security fixes.

## Reporting a vulnerability

Please **do not open a public issue**. Report it privately through
[GitHub private vulnerability reporting](https://github.com/rashid40/turngate/security/advisories/new).

You can expect an acknowledgement within 3 days and a fix or a plan within 14 days.
Fixed issues are published as GitHub security advisories, which Dependabot
shows to everyone using the action.

## How TurnGate limits risk

- It never checks out, builds or runs code from the pull request.
- It never puts PR text (titles, bodies, comments) into shell commands.
- It only calls the GitHub REST API with the token you give it, and needs
  just `contents: read`, `pull-requests: read` and `statuses: write`
  (plus `pull-requests: write` if you turn on `request_ai_rereview`, and
  `actions: write` for the optional sweep mode).
- It has two runtime dependencies, both from the official GitHub Actions toolkit.
- Use it from `pull_request` workflows. Do not use it with `pull_request_target`.

For the strongest guarantee, pin the action to a full commit SHA instead of
`@v1`; Dependabot can keep the SHA up to date for you.
