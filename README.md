# TurnGate

**Review and CI in rounds, not on every push.** *One round, one run.*

[![CI](https://github.com/rashid40/turngate/actions/workflows/ci.yml/badge.svg)](https://github.com/rashid40/turngate/actions/workflows/ci.yml)
[![CodeQL](https://github.com/rashid40/turngate/actions/workflows/codeql.yml/badge.svg)](https://github.com/rashid40/turngate/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/rashid40/turngate/badge)](https://scorecard.dev/viewer/?uri=github.com/rashid40/turngate)

AI reviewers and coding agents work in a loop: the bot comments, the agent pushes a fix, CI runs again, the bot reviews again. Every push pays for a full CI run, and since June 2026 every Copilot review also uses Actions minutes on private repos.

**TurnGate holds your expensive jobs until the review round is over, then runs them once.** Cheap checks like lint still run on every push.

<p align="center"><img src="https://raw.githubusercontent.com/rashid40/turngate/main/.github/assets/how-it-works.png" alt="How TurnGate works: a push or AI review reaches TurnGate. If the review round is not over, expensive jobs wait and only lint runs. When it is over, full CI runs once and the turngate status turns green." width="760"></p>

### What it saves

A PR with one AI review round and 3 fix pushes, on a 20-minute pipeline:

| Event | Without TurnGate | With TurnGate |
|---|---|---|
| Open PR | full CI, 20 min | lint, 2 min |
| Fix 1 | full CI, 20 min | lint, 2 min |
| Fix 2 | full CI, 20 min | lint, 2 min |
| Fix 3 | full CI, 20 min | lint, 2 min |
| Round over | | full CI, 20 min |
| **Total** | **80 min** | **28 min** |

---

## Contents

1. [Quick start](#quick-start)
2. [Inputs](#inputs)
3. [Outputs](#outputs)
4. [Permissions](#permissions)
5. [How it decides](#how-it-decides)
6. [Examples](#examples)
7. [Optional: scheduled sweep](#optional-scheduled-sweep)
8. [FAQ](#faq)

---

## Quick start

Add **one gate job**, **two lines on each expensive job**, and **one report job**:

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:
  pull_request_review:          # re-check when an AI reviewer finishes
    types: [submitted]

jobs:
  gate:
    runs-on: ubuntu-latest
    permissions: { contents: read, pull-requests: read, statuses: write }
    outputs:
      run: ${{ steps.turngate.outputs.run }}
    steps:
      - id: turngate
        uses: rashid40/turngate@v1

  test:
    needs: gate                                  # ← add
    if: needs.gate.outputs.run == 'true'         # ← add
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - run: npm ci && npm test

  turngate-report:
    needs: [gate, test]                          # list every job here
    if: always() && needs.gate.outputs.run == 'true'   # only after a full run
    runs-on: ubuntu-latest
    permissions: { statuses: write, pull-requests: read }
    steps:
      - uses: rashid40/turngate@v1
        with:
          mode: report
          results: ${{ toJSON(needs) }}
```

Then in **Settings → Rules**, make the **`turngate`** status a required check. It stays pending until a full run passes on the latest code, so nothing untested can be merged.

### What the gate itself costs

In GitHub Actions every **job** runs on its own machine, and each job is billed for at least 1 minute. So on a push where TurnGate says "wait":

| Job | Billed |
|---|---|
| `gate` | ~1 min |
| expensive jobs (`test`, …) | 0, they never start |
| `turngate-report` | 0, it only runs after a full run |

**Tip: make the gate free.** If you already have a cheap job that runs on every push (like lint), put the TurnGate step inside it instead of in its own job. Then no extra machine is used at all:

```yaml
jobs:
  lint:                                          # cheap job + gate in one
    runs-on: ubuntu-latest
    permissions: { contents: read, pull-requests: read, statuses: write }
    outputs:
      run: ${{ steps.turngate.outputs.run }}
    steps:
      - id: turngate
        uses: rashid40/turngate@v1
      - uses: actions/checkout@v7
      - run: npm ci && npm run lint

  test:
    needs: lint
    if: needs.lint.outputs.run == 'true'
    # ...
```

---

## Inputs

All inputs are optional.

| Input | Default | Description |
|---|---|---|
| `mode` | `gate` | `gate` decides whether full CI runs. `report` posts the final status after your jobs finish. `sweep` is for the [optional scheduled sweep](#optional-scheduled-sweep). |
| `quiet_minutes` | `10` | Minutes with no new pushes before a round counts as settled. `0` turns the wait off. |
| `max_wait_minutes` | `60` | Safety limit: run full CI after this many quiet minutes even if an AI reviewer never finishes. |
| `ai_reviewers` | `auto` | Reviewer logins to wait for, comma-separated, for example `coderabbitai, copilot-pull-request-reviewer`. `auto` waits for any bot that has reviewed the PR. |
| `ignore_paths` | `**/*.md, docs/**` | Globs. If only these files changed since the last passing run, full CI is skipped. |
| `request_ai_rereview` | `false` | When a round settles, request **one** Copilot re-review. Needs `pull-requests: write`. |
| `status_context` | `turngate` | Name of the commit status to make required. |
| `pr_number` | | PR number for manually started runs. Runs started by the sweep set this automatically. |
| `results` | | Report mode: `${{ toJSON(needs) }}`. |
| `workflow` | `ci.yml` | Sweep mode: the workflow file to start for settled PRs. |
| `token` | `github.token` | Token for the GitHub API. |

**`ignore_paths` globs:** `*` matches within a folder, `**` across folders, `?` one character. A pattern with no `/` matches at any depth, so `*.md` also matches `docs/guide.md`.

## Outputs

| Output | Mode | Description |
|---|---|---|
| `run` | gate | `"true"` when full CI should run now. Use it in `if:` on your expensive jobs. |
| `reason` | gate | Why, for example `Waiting for coderabbitai to review the latest commit.` |
| `started` | sweep | PR numbers that CI was started for, comma-separated. |

## Permissions

| Permission | Needed for |
|---|---|
| `contents: read` | Reading commits and comparing changes |
| `pull-requests: read` | Reading the PR, its reviews and review comments |
| `statuses: write` | Posting the `turngate` status |
| `pull-requests: write` | Only with `request_ai_rereview: true` |
| `actions: write` | Only in sweep mode, to start CI |

TurnGate never checks out or runs your PR's code and never puts PR text into shell commands. See [SECURITY.md](SECURITY.md).

---

## How it decides

The gate is a tiny job (about 10 seconds). It never sleeps, because a waiting job still uses minutes: it looks at the PR, decides, and exits. Skipped jobs use **zero** minutes.

<p align="center"><img src="https://raw.githubusercontent.com/rashid40/turngate/main/.github/assets/how-it-decides.png" alt="Decision flow: drafts are held, code that already passed is skipped with success, otherwise if the review round is over full CI runs and the report sets success or failure, else the PR is held." width="460"></p>

**When is the review round over?** When any of these is true:

| Rule | Example |
|---|---|
| Every AI reviewer has reviewed the latest commit **and** left no new comments | CodeRabbit re-reviews your last fix and says nothing new |
| Every AI reviewer has reviewed the latest commit **and** there were no pushes for `quiet_minutes` | The bot left 2 nits, you decided not to fix them, 10 minutes pass |
| No pushes for `max_wait_minutes`, whatever the reviewers are doing | A reviewer bot is stuck for an hour |

If the PR has no AI reviewers, only the quiet time counts.

These always run full CI right away:

- a push to `main` (or any run that isn't for a PR),
- marking the PR **Ready for review**,
- adding the label **`turngate:run`**,
- starting the workflow manually.

"Same code already passed" means: a previous commit on this PR passed full CI, and since then only files in `ignore_paths` changed.

**What you see on the PR:**

| Status | Example |
|---|---|
| ⏳ pending | *Waiting for coderabbitai to review the latest commit.* |
| ⏳ pending | *Review round finished with no new comments: running full CI.* |
| ✅ success | *Full CI passed.* |
| ✅ success | *Same code already passed: only ignored files changed.* |
| ❌ failure | *Full CI failed: test.* |

---

## Examples

### Single-job CI (everything on one machine)

Many small projects run all of CI in **one job**. TurnGate works there too: put it as the first step and add `if:` to the expensive steps. Waiting pushes then cost about 1 minute (the machine starts, TurnGate says "wait", the rest is skipped), and only one machine is ever used.

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:
  pull_request_review:
    types: [submitted]

jobs:
  ci:
    runs-on: ubuntu-latest
    permissions: { contents: read, pull-requests: read, statuses: write }
    steps:
      - id: turngate
        uses: rashid40/turngate@v1

      - uses: actions/checkout@v7
      - run: npm ci
      - run: npm run lint                              # every push

      - if: steps.turngate.outputs.run == 'true'       # once per round
        run: npm test
      - if: steps.turngate.outputs.run == 'true'
        run: npm run build

      - if: always() && steps.turngate.outputs.run == 'true'
        uses: rashid40/turngate@v1
        with:
          mode: report
          results: '{"gate":{"result":"success","outputs":{"run":"true"}},"ci":{"result":"${{ job.status }}"}}'
```

### Node.js

Lint on every push. Tests and build once per round.

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:
  pull_request_review:
    types: [submitted]

concurrency:
  group: ci-${{ github.head_ref || github.ref_name }}
  cancel-in-progress: true

jobs:
  gate:
    runs-on: ubuntu-latest
    permissions: { contents: read, pull-requests: read, statuses: write }
    outputs:
      run: ${{ steps.turngate.outputs.run }}
    steps:
      - id: turngate
        uses: rashid40/turngate@v1
        with:
          quiet_minutes: 10
          ai_reviewers: coderabbitai

  lint:                                   # every push
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with: { node-version: 24, cache: npm }
      - run: npm ci
      - run: npm run lint

  test:                                   # once per round
    needs: gate
    if: needs.gate.outputs.run == 'true'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with: { node-version: 24, cache: npm }
      - run: npm ci
      - run: npm test

  build:                                  # once per round
    needs: gate
    if: needs.gate.outputs.run == 'true'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with: { node-version: 24, cache: npm }
      - run: npm ci
      - run: npm run build

  turngate-report:
    needs: [gate, lint, test, build]
    if: always() && needs.gate.outputs.run == 'true'   # only after a full run
    runs-on: ubuntu-latest
    permissions: { statuses: write, pull-requests: read }
    steps:
      - uses: rashid40/turngate@v1
        with:
          mode: report
          results: ${{ toJSON(needs) }}
```

### Java (Maven) + Sonar + Karate

Compile on every push. The full quality pipeline runs **once per round, as one unit**: unit tests, then Karate API tests, then the Sonar scan and quality gate, so Sonar always sees complete results.

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:
  pull_request_review:
    types: [submitted]

jobs:
  gate:
    runs-on: ubuntu-latest
    permissions: { contents: read, pull-requests: read, statuses: write }
    outputs:
      run: ${{ steps.turngate.outputs.run }}
    steps:
      - id: turngate
        uses: rashid40/turngate@v1

  compile:                                 # every push (~2 min)
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-java@v5
        with: { distribution: temurin, java-version: 21, cache: maven }
      - run: mvn -B -q compile

  quality:                                 # once per round (~20 min)
    needs: gate
    if: needs.gate.outputs.run == 'true'
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:16
        env: { POSTGRES_DB: orders, POSTGRES_USER: test, POSTGRES_PASSWORD: test }
        ports: ["5432:5432"]
        options: --health-cmd pg_isready --health-interval 5s --health-retries 10
    steps:
      - uses: actions/checkout@v7
        with: { fetch-depth: 0 }           # Sonar needs full history
      - uses: actions/setup-java@v5
        with: { distribution: temurin, java-version: 21, cache: maven }

      - name: Build + unit tests + coverage
        run: mvn -B verify

      - name: Start the app with the JaCoCo agent
        run: |
          java -javaagent:target/jacoco/jacocoagent.jar=destfile=target/jacoco-it.exec \
               -jar target/orders-service.jar \
               --spring.datasource.url=jdbc:postgresql://localhost:5432/orders \
               --spring.datasource.username=test --spring.datasource.password=test &
          echo $! > app.pid
          timeout 120 bash -c 'until curl -sf localhost:8080/actuator/health; do sleep 3; done'

      - name: Karate API tests
        run: mvn -B test -Pkarate -Dkarate.env=ci -DbaseUrl=http://localhost:8080

      - name: Stop the app and build the integration coverage report
        run: kill "$(cat app.pid)" && sleep 5 && mvn -B jacoco:report@report-it

      - name: Sonar scan + quality gate
        env:
          SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}
        run: >
          mvn -B org.sonarsource.scanner.maven:sonar-maven-plugin:sonar
          -Dsonar.host.url=https://sonarcloud.io
          -Dsonar.organization=acme -Dsonar.projectKey=acme_orders-service
          -Dsonar.junit.reportPaths=target/surefire-reports,target/karate-reports
          -Dsonar.coverage.jacoco.xmlReportPaths=target/site/jacoco/jacoco.xml,target/site/jacoco-it/jacoco.xml
          -Dsonar.qualitygate.wait=true

  turngate-report:
    needs: [gate, compile, quality]
    if: always() && needs.gate.outputs.run == 'true'   # only after a full run
    runs-on: ubuntu-latest
    permissions: { statuses: write, pull-requests: read }
    steps:
      - uses: rashid40/turngate@v1
        with:
          mode: report
          results: ${{ toJSON(needs) }}
```

The JaCoCo agent jar copy and the `report-it` execution live in your `pom.xml`, as usual for Maven projects.

### One Copilot re-review per round

With Copilot's **"Review new pushes"** rule on, every fix push triggers another review, and each one uses Actions minutes. Turn that rule **off** and let TurnGate ask for **one** re-review when a round settles:

```yaml
  gate:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write          # to request a reviewer
      statuses: write
    outputs:
      run: ${{ steps.turngate.outputs.run }}
    steps:
      - id: turngate
        uses: rashid40/turngate@v1
        with:
          ai_reviewers: copilot-pull-request-reviewer
          request_ai_rereview: true
```

---

## Optional: scheduled sweep

**You don't need this for TurnGate to work.** The gate already re-checks on every push, every AI review, a label, or "Ready for review".

The sweep covers one gap: a PR goes quiet, the quiet time passes, but no new event arrives to re-check it. GitHub Actions only runs on events, so something has to wake up on a timer. TurnGate's built-in **sweep mode** does the checking and starts CI for you. You only choose **whether** to use it and **how often**.

**1. Add a small schedule workflow.** The `cron` line sets how often it runs:

```yaml
# .github/workflows/turngate-sweep.yml
name: TurnGate sweep
on:
  schedule:
    - cron: "*/30 * * * *"          # every 30 min. Change to taste.
  workflow_dispatch:
permissions:
  contents: read
  pull-requests: read
  statuses: read
  actions: write                    # to start your CI workflow
jobs:
  sweep:
    runs-on: ubuntu-latest
    steps:
      - uses: rashid40/turngate@v1
        with:
          mode: sweep
          workflow: ci.yml          # your CI workflow file
```

**2. Let your CI workflow be started by it.** Add this trigger. The gate reads the PR number automatically:

```yaml
on:
  workflow_dispatch:
    inputs:
      pr: { description: PR number, required: true }
```

On each run, the sweep looks at open PRs (up to 30) that TurnGate is holding, re-checks the rules, and starts CI only for those whose round has settled. It skips drafts, PRs from forks, and PRs that already passed or are running.

| `cron` | Runs per month | Rough cost on a private repo* |
|---|---|---|
| `*/15 * * * *` | ~2,900 | ~2,900 min |
| `*/30 * * * *` | ~1,450 | ~1,450 min |
| `0 * * * *` | ~720 | ~720 min |
| `0 */3 * * *` | ~240 | ~240 min |

\*Each run takes seconds but is billed as at least 1 minute. On **public repos** it's free. On the free plan's ~2,000 private minutes, use hourly or less often, or skip the sweep.

---

## FAQ

**Can untested code get merged?**
No. Make `turngate` a required check. It only turns green after a full run passes, or when the code is identical to code that already passed (apart from `ignore_paths`).

**What happens on pushes to `main`?**
Full CI always runs.

**What about PRs from forks?**
GitHub gives fork PRs a read-only token, so TurnGate can't post its status there. It still decides and logs a warning. For fork-heavy projects, keep a normal required check too.

**Does it work with Java, Python, Go, iOS…?**
Yes. TurnGate only reads PR data from the GitHub API. Your own setup steps handle your language.

**Which AI reviewers are supported?**
Anything that posts a normal GitHub review: CodeRabbit, Copilot, Qodo, Sourcery and others. With `ai_reviewers: auto`, any bot account that reviewed the PR counts.

**How do I force a run?**
Add the label `turngate:run`, mark the PR ready for review, or re-run the workflow.

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
