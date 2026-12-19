# TurnGate

**Review and CI in rounds, not on every push.**
*One round, one run.*

[![CI](https://github.com/rashid40/turngate/actions/workflows/ci.yml/badge.svg)](https://github.com/rashid40/turngate/actions/workflows/ci.yml)
[![CodeQL](https://github.com/rashid40/turngate/actions/workflows/codeql.yml/badge.svg)](https://github.com/rashid40/turngate/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/rashid40/turngate/badge)](https://scorecard.dev/viewer/?uri=github.com/rashid40/turngate)

AI reviewers and coding agents work in a loop: the bot comments, the agent pushes a fix, CI runs again, the bot reviews again. Every push pays for a full CI run. Since June 2026, every Copilot code review also uses Actions minutes on private repos. On the free plan, that can use up your monthly minutes in days.

**TurnGate waits until a review round is over, then runs your full pipeline once.** Cheap checks like lint still run on every push, so you get fast feedback.

### Without TurnGate: full CI on every push

```mermaid
sequenceDiagram
    autonumber
    participant Dev as Developer / AI agent
    participant GH as Pull request
    participant AI as AI reviewer
    participant CI as Full CI (20 min)
    Dev->>GH: push
    GH->>CI: run 💸
    GH->>AI: review
    AI-->>GH: 3 comments
    Dev->>GH: fix 1
    GH->>CI: run 💸
    Dev->>GH: fix 2
    GH->>CI: run 💸
    Dev->>GH: fix 3
    GH->>CI: run 💸
    GH->>AI: review again
```

### With TurnGate: one full run per review round

```mermaid
sequenceDiagram
    autonumber
    participant Dev as Developer / AI agent
    participant GH as Pull request
    participant AI as AI reviewer
    participant TG as TurnGate (10 sec)
    participant CI as Full CI (20 min)
    Dev->>GH: push
    GH->>TG: should full CI run?
    TG-->>GH: ⏸ wait, AI reviewer still working
    AI-->>GH: 3 comments
    Dev->>GH: fix 1, fix 2, fix 3
    GH->>TG: should full CI run?
    TG-->>GH: ⏸ wait, round not settled (lint still runs)
    AI-->>GH: review of latest commit, no new comments
    GH->>TG: should full CI run?
    TG->>CI: ✅ round settled, run once
    CI-->>GH: ✅ turngate status = success, ready to merge
```

| Java service, 20-minute pipeline, 3 AI-fix pushes | Without TurnGate | With TurnGate |
|---|---|---|
| CI minutes | ~90 | ~28 |

---

## Contents

- [Quick start](#quick-start)
- [How it decides](#how-it-decides)
- [Examples](#examples): [Node.js](#nodejs) · [Java + Sonar + Karate](#java-maven--sonar--karate) · [Copilot re-review per round](#one-copilot-re-review-per-round) · [Run CI on a schedule](#optional-start-ci-for-quiet-prs-on-a-schedule)
- [Inputs and outputs](#inputs)
- [Permissions](#permissions)
- [FAQ](#faq)

---

## Quick start

Take your existing workflow and add **one job and two lines per expensive job**:

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:
  pull_request_review:            # + so the gate re-checks when a reviewer finishes
    types: [submitted]

jobs:
  gate:                           # + the whole block
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: read
      statuses: write
    outputs:
      run: ${{ steps.turngate.outputs.run }}
    steps:
      - id: turngate
        uses: rashid40/turngate@v1

  test:
    needs: gate                                   # +
    if: needs.gate.outputs.run == 'true'          # +
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - run: npm ci && npm test

  turngate-report:                # + marks the round as passed or failed
    needs: [gate, test]
    if: always()
    runs-on: ubuntu-latest
    permissions:
      statuses: write
      pull-requests: read
    steps:
      - uses: rashid40/turngate@v1
        with:
          mode: report
          results: ${{ toJSON(needs) }}
```

Then, in **Settings → Rules** (or branch protection), make the **`turngate`** status a required check. It stays *pending* until a full run passes on the latest code, so nothing untested can be merged.

That's it. All other settings are optional.

---

## How it decides

TurnGate is a tiny job (about 10 seconds). It never waits or sleeps, because a waiting job still uses minutes. It looks at the PR, decides, and exits. Skipped jobs use **zero** minutes.

```mermaid
flowchart TD
    E([Push, review, label or ready-for-review event]) --> G{TurnGate}
    G -->|not a PR, e.g. push to main| RUN
    G -->|label turngate:run<br/>or started manually| RUN
    G -->|draft PR| WAIT
    G -->|same code already passed<br/>or only docs changed| SKIP
    G -->|marked ready for review| RUN
    G -->|quiet for max_wait_minutes| RUN
    G -->|AI reviewer hasn't reviewed<br/>the latest commit| WAIT
    G -->|AI review clean,<br/>no new comments| RUN
    G -->|quiet for quiet_minutes| RUN
    G -->|still getting pushes| WAIT

    RUN[✅ Run full CI<br/>status: pending] --> R{turngate-report}
    R -->|all jobs passed| OK[✅ status: success<br/>merge allowed]
    R -->|a job failed| FAIL[❌ status: failure]
    WAIT[⏸ Skip expensive jobs<br/>status: pending<br/>merge blocked]
    SKIP[⏭️ Skip expensive jobs<br/>status: success]

    classDef run fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef wait fill:#fef9c3,stroke:#ca8a04,color:#713f12
    classDef fail fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    class RUN,OK,SKIP run
    class WAIT wait
    class FAIL fail
```

On each run it checks, in this order:

| # | Check | Result |
|---|---|---|
| 1 | Not a pull request (for example a push to `main`) | ✅ run full CI |
| 2 | Started manually, or the PR has the label `turngate:run` | ✅ run |
| 3 | PR is a draft | ⏸ wait until it's marked ready |
| 4 | This exact code already passed, or only `ignore_paths` files changed since | ⏭️ skip, status ✅ success |
| 5 | PR was just marked **Ready for review** | ✅ run |
| 6 | No pushes for `max_wait_minutes` (safety limit) | ✅ run |
| 7 | An AI reviewer hasn't reviewed the latest commit yet | ⏸ wait |
| 8 | AI reviewers finished and left **no new comments** | ✅ run: the round is over |
| 9 | AI reviewers left comments, and no pushes for `quiet_minutes` | ✅ run |
| 10 | No AI reviewers, and no pushes for `quiet_minutes` | ✅ run |
| – | Otherwise | ⏸ wait |

**What starts the run later?** Events that happen anyway: the AI reviewer submitting its review, your next push, marking the PR ready, or adding the `turngate:run` label. If you want a timer as well, see [the schedule example](#optional-start-ci-for-quiet-prs-on-a-schedule).

**What you see on the PR:**

- 🟡 `turngate` — *Waiting for coderabbitai to review the latest commit.*
- 🟡 `turngate` — *Review round finished with no new comments: running full CI.*
- ✅ `turngate` — *Full CI passed.*
- ✅ `turngate` — *Same code already passed: only ignored files changed.*

---

## Examples

### Node.js

A typical app: lint on every push, tests and build once per round.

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

  lint:                                   # cheap: every push
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with: { node-version: 24, cache: npm }
      - run: npm ci
      - run: npm run lint

  test:                                   # expensive: once per round
    needs: gate
    if: needs.gate.outputs.run == 'true'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with: { node-version: 24, cache: npm }
      - run: npm ci
      - run: npm test

  build:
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
    if: always()
    runs-on: ubuntu-latest
    permissions: { statuses: write, pull-requests: read }
    steps:
      - uses: rashid40/turngate@v1
        with:
          mode: report
          results: ${{ toJSON(needs) }}
```

### Java (Maven) + Sonar + Karate

Compile runs on every push. The full quality pipeline (unit tests → Karate API tests → Sonar scan and quality gate) runs **once per round**, as one unit, so Sonar always sees complete results.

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

  compile:                                 # cheap: every push (~2 min)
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
    if: always()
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

With Copilot's **"Review new pushes"** rule turned on, every fix push triggers another review, and each review uses Actions minutes. Turn that rule **off** and let TurnGate request **one** re-review when a round settles:

```yaml
  gate:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write          # needed to request a reviewer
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

### Optional: start CI for quiet PRs on a schedule

If a PR goes quiet and no event arrives, TurnGate has nothing to wake it up. A small scheduled workflow can start CI for open PRs. Each run is short but still billed (about 1 minute), so on a private repo on the free plan, use a long interval or skip this.

```yaml
# .github/workflows/turngate-sweep.yml
name: TurnGate sweep
on:
  schedule:
    - cron: "*/30 * * * *"
permissions:
  actions: write
  pull-requests: read
jobs:
  sweep:
    runs-on: ubuntu-latest
    steps:
      - env:
          GH_TOKEN: ${{ github.token }}
          REPO: ${{ github.repository }}
        run: |
          gh pr list --repo "$REPO" --state open --draft=false --json number,headRefName \
            --jq '.[] | "\(.number) \(.headRefName)"' |
          while read -r number branch; do
            gh workflow run ci.yml --repo "$REPO" --ref "$branch" -f pr="$number"
          done
```

And let your CI accept it:

```yaml
on:
  workflow_dispatch:
    inputs:
      pr: { description: PR number, required: true }
# ...
      - id: turngate
        uses: rashid40/turngate@v1
        with:
          pr_number: ${{ inputs.pr }}
```

---

## Inputs

| Input | Default | What it does |
|---|---|---|
| `mode` | `gate` | `gate` decides; `report` posts the final status after your jobs |
| `quiet_minutes` | `10` | Minutes with no pushes before a round counts as settled |
| `max_wait_minutes` | `60` | Run anyway after this long, even if a reviewer never finishes |
| `ai_reviewers` | `auto` | Reviewer logins to wait for. `auto` = any bot that reviewed the PR |
| `ignore_paths` | `**/*.md, docs/**` | Changes only in these files never trigger a full run |
| `request_ai_rereview` | `false` | Request one Copilot re-review when a round settles |
| `status_context` | `turngate` | Name of the status to make required |
| `pr_number` | | PR number for `workflow_dispatch` runs |
| `results` | | Report mode: `${{ toJSON(needs) }}` |
| `token` | `github.token` | Token for the GitHub API |

Glob rules for `ignore_paths`: `*` matches within a folder, `**` across folders, `?` one character. A pattern with no `/` matches at any depth (`*.md` matches `docs/a.md`).

## Outputs

| Output | Meaning |
|---|---|
| `run` | `"true"` when full CI should run now |
| `reason` | Why, for example `Waiting for coderabbitai to review the latest commit.` |

## Permissions

| Permission | Why |
|---|---|
| `contents: read` | Read commits and compare changes |
| `pull-requests: read` | Read the PR, its reviews and review comments |
| `statuses: write` | Post the `turngate` status |
| `pull-requests: write` | Only with `request_ai_rereview: true` |

TurnGate never checks out or runs your PR's code and never puts PR text into shell commands. See [SECURITY.md](SECURITY.md).

---

## FAQ

**Can untested code get merged?**
No. Make `turngate` a required check. It is only set to success by a full run that passed, or when the code is identical to code that already passed (ignoring `ignore_paths`).

**Pushes to `main`?**
Always run full CI.

**PRs from forks?**
GitHub gives fork PRs a read-only token, so TurnGate can't post its status. It still decides and logs a warning. For fork-heavy projects, keep a normal required check as well.

**Does it work with Java, Python, Go, iOS…?**
Yes. TurnGate only reads PR data from the GitHub API. Your own setup steps handle your language.

**Which AI reviewers are supported?**
Anything that posts a normal GitHub review: CodeRabbit, Copilot, Qodo, Sourcery, and others. With `ai_reviewers: auto`, any bot account that reviewed the PR counts.

**How do I force a run?**
Add the label `turngate:run`, mark the PR ready for review, or re-run the workflow.

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
