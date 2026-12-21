# TurnGate

**Your full CI runs once per AI review round, not on every push.**

[![CI](https://github.com/rashid40/turngate/actions/workflows/ci.yml/badge.svg)](https://github.com/rashid40/turngate/actions/workflows/ci.yml)
[![CodeQL](https://github.com/rashid40/turngate/actions/workflows/codeql.yml/badge.svg)](https://github.com/rashid40/turngate/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/rashid40/turngate/badge)](https://scorecard.dev/viewer/?uri=github.com/rashid40/turngate)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/18479/badge)](https://www.bestpractices.dev/projects/18479)

An AI reviewer comments, the dev or agent pushes a fix, and full CI runs again. Then again for the next fix. TurnGate is a step you add to your existing CI job. It skips the slow steps while the review round is still going and runs them once when it is over.

## What it saves

A 15-minute pipeline, one AI reviewer, 3 fix pushes:

- **Without TurnGate:** 4 full runs = **60 min**
- **With TurnGate:** 7 short runs of about 1 min while the round is going, then 1 full run = **about 22 min**

The saving comes from your slow steps. Each held run still starts the job, so if your whole CI takes 2 minutes, TurnGate saves little.

## Options

Everything is optional. Most people set nothing.

| Name | | What it does | Default |
|---|---|---|---|
| `ai_reviewers` | input | AI reviewers to wait for, e.g. `coderabbitai, copilot`. `none` never waits. | `auto` (detected) |
| `ignore_paths` | input | Changes only to these files never need full CI again. | `**/*.md, docs/**` |
| `job_status` | input | Report step only: `${{ job.status }}`. | |
| `run` | output | `true` when the round is over and full CI should run. | |
| `reason` | output | One line saying why. | |
| `open_comments` | output | JSON list of AI comments still open, for scripts and agents. | |
| `sha` | output | Commit to check out (the PR head for `/turngate run` comments). | |
| `status_sha` | output | Commit the `turngate` status is on, for a report step in another job. | |

**How `auto` finds your AI reviewers:** any bot that reviewed this PR, is requested as a reviewer on it, or reviewed one of the last 10 merged PRs.

**Setting options** goes on the first TurnGate step, under `with:`. Using an output in a later step:

```yaml
steps:
  - id: turngate
    uses: rashid40/turngate@v1
    with:
      ai_reviewers: coderabbitai, copilot      # wait only for these two
      ignore_paths: |                          # one glob per line, or comma separated
        **/*.md
        docs/**
        .github/ISSUE_TEMPLATE/**

  - run: echo "$REASON"                    # e.g. "2 AI comments open."
    env:
      REASON: ${{ steps.turngate.outputs.reason }}
```

There is no wait time to set. TurnGate has no timers: it reacts to pushes, reviews, finished reviewer checks, the `/turngate run` comment and the `turngate:run` label.

## Quick start

Add three things to the CI job you already have: TurnGate as the **first step**, an `if:` on your **slow steps**, and a **report step** at the end.

```yaml
name: CI

on:
  push:
    branches: [main]
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review, labeled]
  pull_request_review:            # an AI reviewer finished
    types: [submitted]
  issue_comment:                  # someone commented /turngate run
    types: [created]
  check_run:                      # an AI reviewer's check finished (CodeRabbit posts no review when it finds nothing)
    types: [completed]

permissions:
  contents: read
  pull-requests: write            # the TurnGate PR comment
  statuses: write                 # the turngate check
  checks: read                    # see when a reviewer's check finished

jobs:
  build:
    # other PR comments, and checks outside PRs, skip the job, which costs nothing
    if: >-
      (github.event_name != 'issue_comment' || (github.event.issue.pull_request && startsWith(github.event.comment.body, '/turngate run'))) &&
      (github.event_name != 'check_run' || github.event.check_run.pull_requests[0])
    concurrency:                    # on the job, not the workflow: see the FAQ
      group: ci-${{ github.event.pull_request.number || github.event.issue.number || github.event.check_run.pull_requests[0].number || github.ref }}
      cancel-in-progress: ${{ github.event.action == 'synchronize' }}   # only a new push cancels
    runs-on: ubuntu-latest
    steps:
      - id: turngate                       # ① first step
        uses: rashid40/turngate@v1

      - uses: actions/checkout@v7
        with:
          ref: ${{ steps.turngate.outputs.sha }}   # the PR code, also for comments

      - run: npm ci                        # fast checks run on every push
      - run: npm run lint

      - run: npm test                      # ② slow steps wait for the round
        if: steps.turngate.outputs.run == 'true'
      - run: npm run build
        if: steps.turngate.outputs.run == 'true'

      - uses: rashid40/turngate@v1         # ③ last step posts the result
        if: always()
        with:
          job_status: ${{ job.status }}
```

Then make **`turngate`** a required check in your branch rules. The job itself is green even when the slow steps were skipped; `turngate` is the check that says whether full CI really passed.

## How a round works

<p align="center"><img src="https://raw.githubusercontent.com/rashid40/turngate/main/.github/assets/how-it-works.png" alt="A push, AI review, /turngate run comment or turngate:run label starts the job. If an AI reviewer has not reviewed the latest commit, or any AI comment is still open, the slow steps are skipped and the TurnGate comment says what is missing. Otherwise full CI runs once and turngate turns green or red." width="480"></p>

- **A push:** the AI reviewer has not seen the new commit yet, so the slow steps are skipped.
- **The AI review arrives:** if it left comments, the slow steps are skipped again, because fixes are coming.
- **A comment counts as done** when the code under it changes (fixed), the reviewer marks it as addressed (CodeRabbit adds "✅ Addressed in commit …" when a fix lands somewhere else), or its conversation is resolved (skipped on purpose).
- **When every AI reviewer has reviewed the latest commit and no AI comments are open, full CI runs once.**

A few shortcuts: draft PRs wait until they are marked ready. If the same code already passed, `turngate` goes green without running again. If full CI already failed on this commit, it stays red until a fix is pushed or someone comments `/turngate run`. Pushes to `main` always run full CI.

## When TurnGate is waiting

TurnGate keeps **one comment** on the PR and edits it as things change. It is written so a dev or a coding agent knows exactly what to do:

> ### ⏸ TurnGate: full CI is waiting
> The AI review round on `a1b2c3d` is not finished yet.
>
> **2 AI comments are still open:**
> - [ ] [`src/api.ts:42`](#) **coderabbitai**: Handle a null user.
> - [ ] [`src/db.ts:10`](#) **coderabbitai**: Close the connection.
>
> **What to do:**
> 1. Fix a comment and push. A comment counts as fixed once the code under it changes, or once the reviewer marks it as addressed.
> 2. Skipping a comment on purpose? Resolve its conversation. Resolving alone does not start CI, so if nothing else is left, comment `/turngate run`.
> 3. Need full CI now anyway? Comment `/turngate run` or add the label `turngate:run`.

Then it changes to "full CI is running", and finally "passed" or "failed".

**If a reviewer may not review by itself**, the comment says why: its check on the commit was skipped (for example *"Review skipped: manual review required"*) or it posted that it hit its review limit. It then tells you to ask the reviewer again or comment `/turngate run`.

**Notes outside the diff:** some reviewers put extra findings in the review summary instead of conversations (CodeRabbit's "Additional comments" and "Nitpicks"). They never block CI, and the comment links each reviewer's latest summary so they aren't missed.

**Run full CI now:** comment **`/turngate run`** on the PR, or add the label **`turngate:run`** (TurnGate removes it again, so it works as a one-time button). TurnGate reacts with 🚀 to the comment.
For safety, the comment only works for people with write access and on PRs from the same repo, not forks.

**For coding agents**, add this to `AGENTS.md` or `.github/copilot-instructions.md`:

```markdown
## CI (TurnGate)
Full CI runs once per review round. If the `turngate` check is pending, read the
TurnGate comment on the PR: fix each open AI comment and push, or resolve its
conversation if you skip it on purpose. If you only resolved comments and pushed
nothing, comment `/turngate run`. Never push empty commits to restart CI.
```

## Reviewer setup

- **CodeRabbit:** works as is when it reviews every push. When it finds nothing, it posts no GitHub review and only finishes its check; the `check_run` trigger in the Quick start is what lets TurnGate notice that. On public repos with fewer than 10 stars, or with auto review turned off, it only reviews when asked. Then comment `@coderabbitai review` (or tick its *Trigger review* box) after each push; the TurnGate comment reminds you. TurnGate can't ask for you, because CodeRabbit ignores requests from the Actions bot. On the free plan CodeRabbit also has an hourly review limit. It reports that by editing an earlier comment, and edits don't start workflows, so the TurnGate comment only mentions the limit the next time TurnGate runs. If a review you asked for doesn't come, check CodeRabbit's comment and use `/turngate run`.
- **Copilot:** turn on *Automatically request Copilot code review* with **Review new pushes** in your repo's rules, so Copilot reviews each new commit. If it's off, TurnGate asks Copilot for a review itself once no comments are open and Copilot hasn't seen the latest commit; if GitHub refuses, the comment asks you to re-request it.
- **Sonar AI code review** that runs inside your CI scan: it is one of your slow steps, so don't list it in `ai_reviewers`.
- **Reviewers that only post a summary comment**, with no review: TurnGate can't tell when they are done. Use `/turngate run`, or leave them out.

## FAQ

**What if the AI reviewer never answers?**
`turngate` stays pending and the comment says who it is waiting for, and why if the reviewer skipped the commit or ran out of reviews. Comment `/turngate run`. There are no timers, because a timer would need a scheduled workflow that costs minutes.

**Where does a `/turngate run` job show up?**
GitHub runs comment-triggered workflows on the default branch, so that job is listed under the default branch's latest commit, not the PR's. The `turngate` check on the PR still shows its result, which is why `turngate` is the check to require.

**What do the short runs cost?**
On private repos GitHub bills each job at least 1 minute, so a skipped run costs about 1 minute instead of your full pipeline. On public repos Actions is free.

**Can I just use `cancel-in-progress: true`?**
Not on its own. Every PR event joins the concurrency group: a review, a label, even a "thanks" comment whose job is skipped. With plain `cancel-in-progress: true`, any of them kills the full CI that is running, and you pay for it again. Without cancelling, GitHub keeps only one waiting run per group and drops the older one, so a waiting `/turngate run` can be lost.
The Quick start avoids both: the group is set on the **job**, so skipped jobs never join it, and it cancels **only when new commits are pushed** (`synchronize`), when the running commit is out of date anyway. TurnGate also covers what is left:
- A cancelled run sets `turngate` back to pending on the commit that ran, not on the new one, and the new push is judged as usual.
- A `/turngate run` that GitHub dropped is picked up by the next run: TurnGate looks for commands it never answered with 🚀.

Comment and check runs use the workflow file from your default branch, so change it there.

**What if we stop using an AI reviewer?**
With `auto`, a bot you removed still counts while it appears in the last 10 merged PRs, so TurnGate keeps waiting for it on new PRs. Set `ai_reviewers` to the bots you still use (or comment `/turngate run`) until those 10 PRs have gone by.

**Why a commit status and not a check run?**
TurnGate posts the `turngate` commit status, which needs `statuses: write`. It only reads check runs (`checks: read`), to see when a reviewer's check finished. A status can be set by any job with the built-in token and stays one stable name to require.

**Which comments count as `/turngate run`?**
Only a comment whose first line is `/turngate run`, optionally followed by a space and more text, from someone with write access. `/turngate running` or a quote of the command does not count. The job's `if:` is a cheap pre-filter; TurnGate checks again.

**Can TurnGate mark a draft PR ready when the round is done?**
Not yet. Today full CI waits while a PR is a draft and the round starts when it is marked ready. Running the round on drafts and marking them ready once full CI passes is planned as an opt-in.

**Pull requests from forks?**
GitHub gives fork PRs a read-only token, so TurnGate can't post its check or comment there. It logs a warning and the job goes on. If you get many fork PRs, don't make `turngate` required.

**Can I use my own token?**
Yes, pass `token:` to both TurnGate steps. The built-in token is enough for everything above.

**My pipeline has several jobs.**
Put TurnGate in its own small job and make the others wait for it. Keep `on:` and `permissions:` from the Quick start.

```yaml
jobs:
  gate:
    if: >-
      (github.event_name != 'issue_comment' || (github.event.issue.pull_request && startsWith(github.event.comment.body, '/turngate run'))) &&
      (github.event_name != 'check_run' || github.event.check_run.pull_requests[0])
    concurrency:
      group: ci-${{ github.event.pull_request.number || github.event.issue.number || github.event.check_run.pull_requests[0].number || github.ref }}
      cancel-in-progress: ${{ github.event.action == 'synchronize' }}
    runs-on: ubuntu-latest
    outputs:
      run: ${{ steps.turngate.outputs.run }}
      sha: ${{ steps.turngate.outputs.sha }}
      status_sha: ${{ steps.turngate.outputs.status_sha }}
    steps:
      - id: turngate
        uses: rashid40/turngate@v1

  test:
    needs: gate
    if: needs.gate.outputs.run == 'true'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          ref: ${{ needs.gate.outputs.sha }}   # the PR code, also for comments
      - run: npm ci && npm test

  report:
    needs: [gate, test]
    if: always() && needs.gate.outputs.run == 'true'
    runs-on: ubuntu-latest
    steps:
      - uses: rashid40/turngate@v1
        env:
          TURNGATE_STATUS_SHA: ${{ needs.gate.outputs.status_sha }}   # report on the commit that ran
        with:
          job_status: ${{ contains(needs.*.result, 'failure') && 'failure' || contains(needs.*.result, 'cancelled') && 'cancelled' || 'success' }}
```

## License

[MIT](LICENSE)
