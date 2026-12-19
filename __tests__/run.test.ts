import { describe, expect, it, vi } from 'vitest'
import {
  changedSinceLastPass,
  collectDoneSignals,
  inlineCommentAuthorsOnHead,
  MAX_COMMITS_TO_SCAN,
  toReviews,
  type GitHubApi,
  type OpenPull,
  type RawCheckRun,
  type RawIssueComment,
  type RawReview,
  type RawReviewComment,
  type RawStatus,
} from '../src/github.js'
import { MAX_PRS_PER_SWEEP, runGate, runReport, runSweep, type EventContext } from '../src/run.js'
import { config, HEAD, minutesAgo, NOW, OLD } from './helpers.js'

interface FakeOptions {
  draft?: boolean
  labels?: string[]
  reviews?: RawReview[]
  reviewComments?: RawReviewComment[]
  issueComments?: RawIssueComment[]
  checkRuns?: RawCheckRun[]
  rawStatuses?: RawStatus[]
  checkRunsError?: Error
  commits?: string[]
  lastPushAt?: Date
  statuses?: Record<string, string>
  compare?: string[] | null
  setStatusError?: Error
  requestReviewersError?: Error
  descriptions?: Record<string, string>
  openPulls?: OpenPull[]
  dispatchError?: Error
}

function fakeApi(o: FakeOptions = {}) {
  const api = {
    getPull: vi.fn(async (n: number) => ({
      number: n,
      draft: o.draft ?? false,
      headSha: HEAD,
      headRef: 'feature',
      labels: o.labels ?? [],
    })),
    listReviews: vi.fn(async () => o.reviews ?? []),
    listReviewComments: vi.fn(async () => o.reviewComments ?? []),
    listIssueComments: vi.fn(async () => o.issueComments ?? []),
    listCheckRuns: vi.fn(async () => {
      if (o.checkRunsError) throw o.checkRunsError
      return o.checkRuns ?? []
    }),
    listStatuses: vi.fn(async () => o.rawStatuses ?? []),
    listPullCommitShas: vi.fn(async () => o.commits ?? [OLD, HEAD]),
    getCommitDate: vi.fn(async () => o.lastPushAt ?? minutesAgo(1)),
    getStatus: vi.fn(async (sha: string) => {
      const st = o.statuses?.[sha]
      return st === undefined ? undefined : { state: st, description: o.descriptions?.[sha] ?? '' }
    }),
    listOpenPulls: vi.fn(async () => o.openPulls ?? []),
    dispatchWorkflow: vi.fn(async () => {
      if (o.dispatchError) throw o.dispatchError
    }),
    compareFiles: vi.fn(async () => (o.compare === undefined ? ['src/app.ts'] : o.compare)),
    setStatus: vi.fn(async () => {
      if (o.setStatusError) throw o.setStatusError
    }),
    requestReviewers: vi.fn(async () => {
      if (o.requestReviewersError) throw o.requestReviewersError
    }),
  } satisfies GitHubApi
  return api
}

const log = () => ({ info: vi.fn(), warning: vi.fn() })
const prCtx: EventContext = { eventName: 'pull_request', action: 'synchronize', prNumber: 7, sha: 'merge', runUrl: 'https://run' }

const rawReview = (o: Partial<RawReview> = {}): RawReview => ({
  id: 1,
  login: 'coderabbitai[bot]',
  userType: 'Bot',
  commitId: HEAD,
  state: 'COMMENTED',
  body: '',
  ...o,
})

describe('toReviews', () => {
  it('normalizes logins and drops pending, dismissed and commit-less reviews', () => {
    const reviews = toReviews([
      rawReview({ id: 1 }),
      rawReview({ id: 2, state: 'PENDING' }),
      rawReview({ id: 3, state: 'DISMISSED' }),
      rawReview({ id: 4, commitId: null }),
      rawReview({ id: 5, login: 'alice', userType: 'User', state: 'APPROVED' }),
    ])
    expect(reviews).toEqual([
      { reviewer: 'coderabbitai', isBot: true, commitId: HEAD, state: 'COMMENTED' },
      { reviewer: 'alice', isBot: false, commitId: HEAD, state: 'APPROVED' },
    ])
  })
})

describe('collectDoneSignals', () => {
  it('collects reviews, finished checks, finished statuses and bot comments after the push', () => {
    const signals = collectDoneSignals({
      headSha: HEAD,
      lastPushAt: minutesAgo(5),
      ownContext: 'turngate',
      reviews: toReviews([rawReview(), rawReview({ login: 'old-bot[bot]', commitId: OLD })]),
      checkRuns: [
        { name: 'CodeRabbit', appSlug: 'coderabbitai', status: 'completed' },
        { name: 'Still going', appSlug: 'slowbot', status: 'in_progress' },
      ],
      statuses: [
        { context: 'SonarCloud Code Analysis', state: 'success' },
        { context: 'pending-bot', state: 'pending' },
        { context: 'turngate', state: 'success' },
      ],
      issueComments: [
        { login: 'qodo-merge-pro[bot]', userType: 'Bot', createdAt: minutesAgo(1) },
        { login: 'stale-bot[bot]', userType: 'Bot', createdAt: minutesAgo(30) },
        { login: 'alice', userType: 'User', createdAt: minutesAgo(1) },
      ],
    })
    expect(signals).toEqual(['coderabbit', 'coderabbitai', 'qodo-merge-pro', 'sonarcloudcodeanalysis'])
  })

  it('drops empty names', () => {
    const signals = collectDoneSignals({
      headSha: HEAD,
      lastPushAt: NOW,
      ownContext: 'turngate',
      reviews: [],
      checkRuns: [{ name: 'x-check', appSlug: '', status: 'completed' }],
      statuses: [],
      issueComments: [],
    })
    expect(signals).toEqual(['x-check'])
  })
})

describe('inlineCommentAuthorsOnHead', () => {
  it('keeps only comments on the head commit', () => {
    expect(
      inlineCommentAuthorsOnHead(
        [
          { login: 'CodeRabbitAI[bot]', commitId: HEAD },
          { login: 'coderabbitai[bot]', commitId: OLD },
          { login: 'x', commitId: null },
        ],
        HEAD,
      ),
    ).toEqual(['coderabbitai'])
  })
})

describe('changedSinceLastPass', () => {
  it('returns [] when the head already passed', async () => {
    const api = fakeApi({ statuses: { [HEAD]: 'success' } })
    expect(await changedSinceLastPass(api, 7, HEAD, 'turngate')).toEqual([])
  })

  it('compares against the newest passing commit', async () => {
    const api = fakeApi({ commits: ['a', OLD, 'b', HEAD], statuses: { [OLD]: 'success', a: 'success' } })
    expect(await changedSinceLastPass(api, 7, HEAD, 'turngate')).toEqual(['src/app.ts'])
    expect(api.compareFiles).toHaveBeenCalledWith(OLD, HEAD)
  })

  it('returns null when nothing passed', async () => {
    const api = fakeApi({ statuses: { [OLD]: 'pending' } })
    expect(await changedSinceLastPass(api, 7, HEAD, 'turngate')).toBeNull()
  })

  it('checks the head even if the commit list does not include it, and scans a bounded number of commits', async () => {
    const commits = Array.from({ length: 50 }, (_, i) => `c${i}`)
    const api = fakeApi({ commits })
    await changedSinceLastPass(api, 7, HEAD, 'turngate')
    expect(api.getStatus).toHaveBeenCalledTimes(MAX_COMMITS_TO_SCAN + 1)
    expect(api.getStatus.mock.calls[0]?.[0]).toBe(HEAD)
  })
})

describe('runGate', () => {
  it('waits and posts a pending status right after a push', async () => {
    const api = fakeApi()
    const l = log()
    const result = await runGate(api, prCtx, config(), l, NOW)
    expect(result.run).toBe(false)
    expect(api.setStatus).toHaveBeenCalledWith(HEAD, 'pending', 'turngate', expect.stringContaining('Waiting'), 'https://run')
    expect(l.info).toHaveBeenCalledWith(expect.stringContaining('PR #7 @ head000'))
  })

  it('runs after the quiet period', async () => {
    const api = fakeApi({ lastPushAt: minutesAgo(15) })
    expect((await runGate(api, prCtx, config(), log(), NOW)).run).toBe(true)
  })

  it('posts success and skips when only ignored files changed', async () => {
    const api = fakeApi({ statuses: { [OLD]: 'success' }, compare: ['README.md'] })
    const result = await runGate(api, prCtx, config({ ignore_paths: '*.md' }), log(), NOW)
    expect(result.run).toBe(false)
    expect(api.setStatus).toHaveBeenCalledWith(HEAD, 'success', 'turngate', expect.any(String), 'https://run')
  })

  it('uses pr_number from config for workflow_dispatch', async () => {
    const api = fakeApi()
    const result = await runGate(api, { eventName: 'workflow_dispatch', sha: 'x' }, config({ pr_number: '9' }), log(), NOW)
    expect(api.getPull).toHaveBeenCalledWith(9)
    expect(result.run).toBe(true)
  })

  it('runs for non-PR events and posts on the event sha', async () => {
    const api = fakeApi()
    const result = await runGate(api, { eventName: 'push', sha: 'abc' }, config(), log(), NOW)
    expect(result.run).toBe(true)
    expect(api.getPull).not.toHaveBeenCalled()
    expect(api.setStatus).toHaveBeenCalledWith('abc', 'pending', 'turngate', expect.any(String), undefined)
  })

  it('warns instead of failing when the status cannot be posted (fork PRs)', async () => {
    const api = fakeApi({ setStatusError: new Error('Resource not accessible by integration') })
    const l = log()
    await expect(runGate(api, prCtx, config(), l, NOW)).resolves.toMatchObject({ run: false })
    expect(l.warning).toHaveBeenCalledWith(expect.stringContaining('Resource not accessible'))
  })

  describe('request_ai_rereview', () => {
    const settled = { lastPushAt: minutesAgo(15) }

    it('requests one Copilot review when the round settles', async () => {
      const api = fakeApi(settled)
      await runGate(api, prCtx, config({ request_ai_rereview: 'true' }), log(), NOW)
      expect(api.requestReviewers).toHaveBeenCalledWith(7, ['copilot-pull-request-reviewer[bot]'])
    })

    it('does not request when Copilot already reviewed the head', async () => {
      const api = fakeApi({ ...settled, reviews: [rawReview({ login: 'Copilot' })] })
      await runGate(api, prCtx, config({ request_ai_rereview: 'true' }), log(), NOW)
      expect(api.requestReviewers).not.toHaveBeenCalled()
    })

    it('does not request when Copilot is not among the configured reviewers', async () => {
      const api = fakeApi(settled)
      await runGate(api, prCtx, config({ request_ai_rereview: 'true', ai_reviewers: 'coderabbitai' }), log(), NOW)
      expect(api.requestReviewers).not.toHaveBeenCalled()
    })

    it('does not request while still waiting', async () => {
      const api = fakeApi()
      await runGate(api, prCtx, config({ request_ai_rereview: 'true' }), log(), NOW)
      expect(api.requestReviewers).not.toHaveBeenCalled()
    })

    it('warns if the request fails', async () => {
      const api = fakeApi({ ...settled, requestReviewersError: new Error('nope') })
      const l = log()
      await runGate(api, prCtx, config({ request_ai_rereview: 'true' }), l, NOW)
      expect(l.warning).toHaveBeenCalledWith(expect.stringContaining('nope'))
    })
  })
})

describe('runReport', () => {
  const results = (run: string, test: string) =>
    JSON.stringify({ gate: { result: 'success', outputs: { run } }, test: { result: test } })

  it('posts success on the PR head', async () => {
    const api = fakeApi()
    await runReport(api, prCtx, config({ mode: 'report', results: results('true', 'success') }), log())
    expect(api.setStatus).toHaveBeenCalledWith(HEAD, 'success', 'turngate', 'Full CI passed.', 'https://run')
  })

  it('posts on the event sha when there is no PR', async () => {
    const api = fakeApi()
    await runReport(api, { eventName: 'push', sha: 'abc' }, config({ mode: 'report', results: results('true', 'failure') }), log())
    expect(api.setStatus).toHaveBeenCalledWith('abc', 'failure', 'turngate', 'Full CI failed: test.', undefined)
  })

  it('does nothing when the gate did not run full CI', async () => {
    const api = fakeApi()
    await runReport(api, prCtx, config({ mode: 'report', results: results('false', 'skipped') }), log())
    expect(api.setStatus).not.toHaveBeenCalled()
  })

  it('requires results or job_status', async () => {
    await expect(runReport(fakeApi(), prCtx, config({ mode: 'report' }), log())).rejects.toThrow(/job_status/)
  })
})

describe('runSweep', () => {
  const pull = (o: Partial<OpenPull> = {}): OpenPull => ({
    number: 7,
    draft: false,
    headSha: HEAD,
    headRef: 'feature',
    fromFork: false,
    ...o,
  })
  const waiting = { statuses: { [HEAD]: 'pending' }, descriptions: { [HEAD]: 'Waiting for 10 min with no pushes.' } }

  it('starts CI for a held PR whose round has settled', async () => {
    const api = fakeApi({ ...waiting, openPulls: [pull()], lastPushAt: minutesAgo(15) })
    const result = await runSweep(api, config({ mode: 'sweep', workflow: 'ci.yml' }), log(), NOW)
    expect(result).toEqual({ started: [7], checked: 1 })
    expect(api.dispatchWorkflow).toHaveBeenCalledWith('ci.yml', 'feature', { pr: '7' })
  })

  it('leaves a PR alone while its round is still going', async () => {
    const api = fakeApi({ ...waiting, openPulls: [pull()], lastPushAt: minutesAgo(2) })
    expect((await runSweep(api, config({ mode: 'sweep' }), log(), NOW)).started).toEqual([])
    expect(api.dispatchWorkflow).not.toHaveBeenCalled()
  })

  it('skips drafts, forks, PRs with no status, finished PRs and PRs already running', async () => {
    const api = fakeApi({
      statuses: { s3: 'success', s4: 'pending' },
      descriptions: { s4: 'No pushes for 12 min: running full CI.' },
      openPulls: [
        pull({ number: 1, draft: true }),
        pull({ number: 2, fromFork: true }),
        pull({ number: 3, headSha: 's3' }),
        pull({ number: 4, headSha: 's4' }),
        pull({ number: 5, headSha: 's5' }),
      ],
      lastPushAt: minutesAgo(30),
    })
    const result = await runSweep(api, config({ mode: 'sweep' }), log(), NOW)
    expect(result).toEqual({ started: [], checked: 3 })
    expect(api.getPull).not.toHaveBeenCalled()
  })

  it('checks a bounded number of PRs per run', async () => {
    const api = fakeApi({ openPulls: Array.from({ length: 50 }, (_, i) => pull({ number: i + 1, headSha: `s${i}` })) })
    expect((await runSweep(api, config({ mode: 'sweep' }), log(), NOW)).checked).toBe(MAX_PRS_PER_SWEEP)
  })

  it('warns and carries on if a dispatch fails', async () => {
    const api = fakeApi({ ...waiting, openPulls: [pull()], lastPushAt: minutesAgo(15), dispatchError: new Error('no workflow_dispatch trigger') })
    const l = log()
    expect((await runSweep(api, config({ mode: 'sweep' }), l, NOW)).started).toEqual([])
    expect(l.warning).toHaveBeenCalledWith(expect.stringContaining('no workflow_dispatch trigger'))
  })
})

describe('gatherFacts signals', () => {
  it('uses a finished reviewer check as "done" and runs on a clean round', async () => {
    const api = fakeApi({
      reviews: [rawReview({ commitId: OLD })],
      checkRuns: [{ name: 'CodeRabbit', appSlug: 'coderabbitai', status: 'completed' }],
    })
    expect((await runGate(api, prCtx, config(), log(), NOW)).run).toBe(true)
  })

  it('waits when the reviewer left inline comments on the latest commit', async () => {
    const api = fakeApi({ reviews: [rawReview()], reviewComments: [{ login: 'coderabbitai[bot]', commitId: HEAD }] })
    expect((await runGate(api, prCtx, config(), log(), NOW)).run).toBe(false)
  })

  it('carries on with a warning if check runs cannot be read', async () => {
    const api = fakeApi({ reviews: [rawReview()], checkRunsError: new Error('Resource not accessible') })
    const l = log()
    expect((await runGate(api, prCtx, config(), l, NOW)).run).toBe(true)
    expect(l.warning).toHaveBeenCalledWith(expect.stringContaining('checks: read'))
  })
})

describe('relay events (check_run on the default branch)', () => {
  const relayCtx: EventContext = { eventName: 'check_run', prNumber: 7, sha: 'main-sha', workflowFile: 'ci.yml' }
  const settled = {
    reviews: [rawReview({ commitId: OLD })],
    checkRuns: [{ name: 'CodeRabbit', appSlug: 'coderabbitai', status: 'completed' }],
  }

  it('starts the workflow on the PR branch and never runs CI in place', async () => {
    const api = fakeApi(settled)
    const result = await runGate(api, relayCtx, config(), log(), NOW)
    expect(result.run).toBe(false)
    expect(result.reason).toContain('Started ci.yml for PR #7')
    expect(api.dispatchWorkflow).toHaveBeenCalledWith('ci.yml', 'feature', { pr: '7' })
  })

  it('prefers the workflow input over the current workflow', async () => {
    const api = fakeApi(settled)
    await runGate(api, relayCtx, config({ workflow: 'build.yml' }), log(), NOW)
    expect(api.dispatchWorkflow).toHaveBeenCalledWith('build.yml', 'feature', { pr: '7' })
  })

  it('does not start CI twice', async () => {
    const api = fakeApi({
      ...settled,
      statuses: { [HEAD]: 'pending' },
      descriptions: { [HEAD]: 'Review round finished with no new comments: running full CI.' },
    })
    const result = await runGate(api, relayCtx, config(), log(), NOW)
    expect(result.reason).toContain('already running')
    expect(api.dispatchWorkflow).not.toHaveBeenCalled()
  })

  it('only posts the waiting status when the round is not over', async () => {
    const api = fakeApi({ reviews: [rawReview({ commitId: OLD })] })
    const result = await runGate(api, relayCtx, config(), log(), NOW)
    expect(result.run).toBe(false)
    expect(api.dispatchWorkflow).not.toHaveBeenCalled()
    expect(api.setStatus).toHaveBeenCalledWith(HEAD, 'pending', 'turngate', expect.stringContaining('Waiting'), undefined)
  })

  it('needs a workflow name', async () => {
    const api = fakeApi(settled)
    await expect(runGate(api, { ...relayCtx, workflowFile: undefined }, config(), log(), NOW)).rejects.toThrow(/workflow/)
  })
})

describe('runReport with job_status', () => {
  it('posts success for a passing single job', async () => {
    const api = fakeApi()
    await runReport(api, prCtx, config({ mode: 'report', job_status: 'success' }), log())
    expect(api.setStatus).toHaveBeenCalledWith(HEAD, 'success', 'turngate', 'Full CI passed.', 'https://run')
  })

  it('posts failure for a failing single job', async () => {
    const api = fakeApi()
    await runReport(api, prCtx, config({ mode: 'report', job_status: 'failure' }), log())
    expect(api.setStatus).toHaveBeenCalledWith(HEAD, 'failure', 'turngate', 'Full CI failed.', 'https://run')
  })

  it('stays quiet when cancelled', async () => {
    const api = fakeApi()
    await runReport(api, prCtx, config({ mode: 'report', job_status: 'cancelled' }), log())
    expect(api.setStatus).not.toHaveBeenCalled()
  })

  it('rejects anything else', async () => {
    await expect(runReport(fakeApi(), prCtx, config({ mode: 'report', job_status: 'weird' }), log())).rejects.toThrow(/job_status/)
  })
})
