import { describe, expect, it, vi } from 'vitest'
import { RUN_LABEL, STATUS_CONTEXT } from '../src/config.js'
import { COMMENT_MARKER } from '../src/comment.js'
import {
  changedSinceLastPass,
  collectDoneSignals,
  collectReviewerNotes,
  isAddressed,
  MAX_COMMITS_TO_SCAN,
  openComments,
  summarize,
  toReviews,
  type GitHubApi,
  type IssueComment,
  type PrComment,
  type RawCheckRun,
  type RawReview,
  type RawThread,
} from '../src/github.js'
import { summarizeJobStatus } from '../src/report.js'
import { runGate, runReport, type EventContext, type RunCommand } from '../src/run.js'
import { config, HEAD, OLD } from './helpers.js'

interface FakeOptions {
  draft?: boolean
  labels?: string[]
  requestedBots?: string[]
  reviews?: RawReview[]
  threads?: RawThread[]
  recentBots?: string[]
  recentError?: Error
  checkRuns?: RawCheckRun[]
  commits?: string[]
  statuses?: Record<string, { state: string; description: string }>
  compare?: string[] | null
  existingComment?: PrComment
  fromFork?: boolean
  setStatusError?: Error
  commentError?: Error
  comments?: IssueComment[]
}

function fakeApi(o: FakeOptions = {}) {
  const api = {
    getPull: vi.fn(async (n: number) => ({
      number: n,
      draft: o.draft ?? false,
      headSha: HEAD,
      labels: o.labels ?? [],
      fromFork: o.fromFork ?? false,
      requestedBots: o.requestedBots ?? [],
    })),
    listReviews: vi.fn(async () => o.reviews ?? []),
    listReviewThreads: vi.fn(async () => o.threads ?? []),
    listRecentReviewerBots: vi.fn(async () => {
      if (o.recentError) throw o.recentError
      return o.recentBots ?? []
    }),
    listCheckRuns: vi.fn(async () => o.checkRuns ?? []),
    listPullCommitShas: vi.fn(async () => o.commits ?? [OLD, HEAD]),
    getStatus: vi.fn(async (sha: string) => o.statuses?.[sha]),
    compareFiles: vi.fn(async () => (o.compare === undefined ? ['src/a.ts'] : o.compare)),
    setStatus: vi.fn(async () => {
      if (o.setStatusError) throw o.setStatusError
    }),
    findComment: vi.fn(async () => {
      if (o.commentError) throw o.commentError
      return o.existingComment
    }),
    createComment: vi.fn(async (_n: number, body: string) => ({ id: 9, body, url: 'https://x/new' })),
    updateComment: vi.fn(async () => undefined),
    removeLabel: vi.fn(async () => undefined),
    reactToComment: vi.fn(async () => undefined),
    requestCopilotReview: vi.fn(async () => undefined),
    listComments: vi.fn(async () => o.comments ?? []),
  } satisfies GitHubApi
  return api
}

const log = () => ({ info: vi.fn(), warning: vi.fn() })
const ctx = (overrides: Partial<EventContext> = {}): EventContext => ({
  eventName: 'pull_request',
  prNumber: 7,
  sha: 'merge',
  runUrl: 'https://run',
  ...overrides,
})

const bot = (login: string, commitId: string | null = HEAD, state = 'COMMENTED'): RawReview => ({
  login,
  userType: 'Bot',
  commitId,
  state,
  body: '',
  url: '',
})

const thread = (overrides: Partial<RawThread> = {}): RawThread => ({
  isResolved: false,
  isOutdated: false,
  path: 'src/a.ts',
  line: 4,
  author: 'coderabbitai',
  body: '_⚠️ Potential issue_\n\nHandle null',
  url: 'https://x/t',
  ...overrides,
})

describe('github helpers', () => {
  it('toReviews drops pending, dismissed and commit-less reviews', () => {
    const got = toReviews([bot('a[bot]'), bot('b', null), bot('c', HEAD, 'PENDING'), bot('d', HEAD, 'DISMISSED'), { ...bot('Eve'), userType: 'User' }])
    expect(got).toEqual([
      { reviewer: 'a', isBot: true, commitId: HEAD, state: 'COMMENTED' },
      { reviewer: 'eve', isBot: false, commitId: HEAD, state: 'COMMENTED' },
    ])
  })

  it('collectDoneSignals uses head reviews and finished checks', () => {
    const got = collectDoneSignals(
      HEAD,
      toReviews([bot('copilot-pull-request-reviewer[bot]'), bot('old', OLD)]),
      [
        { name: 'CodeRabbit', appSlug: 'coderabbitai', status: 'completed', conclusion: 'success', title: null },
        { name: 'Sonar', appSlug: 'sonar', status: 'in_progress', conclusion: null, title: null },
        { name: 'Qodo', appSlug: 'qodo', status: 'completed', conclusion: 'skipped', title: null },
        { name: '', appSlug: '', status: 'completed', conclusion: 'neutral', title: null },
      ],
    )
    expect(got).toEqual(['coderabbit', 'coderabbitai', 'copilot-pull-request-reviewer'])
  })

  it('openComments keeps only unresolved, unchanged conversations', () => {
    const got = openComments([thread(), thread({ isResolved: true }), thread({ isOutdated: true }), thread({ author: 'Copilot[bot]' })])
    expect(got).toHaveLength(2)
    expect(got[0]).toEqual({ author: 'coderabbitai', path: 'src/a.ts', line: 4, url: 'https://x/t', summary: 'Handle null' })
    expect(got[1]?.author).toBe('copilot')
  })

  it('openComments drops comments the reviewer marked as addressed', () => {
    const addressed = thread({ body: 'Use <\n\n<!-- x -->\n\n✅ Addressed in commit 762b1b9' })
    expect(openComments([thread(), addressed])).toHaveLength(1)
    expect(isAddressed('Addressed in commits abc1234 to def5678')).toBe(true)
    expect(isAddressed('This should be addressed in commit messages')).toBe(false)
  })

  it('toReviews keeps a link to reviews that have summary text', () => {
    const got = toReviews([{ ...bot('a[bot]'), body: 'Actionable comments posted: 2', url: 'https://x/r' }, { ...bot('b[bot]'), body: ' ', url: 'https://x/s' }])
    expect(got[0]?.summaryUrl).toBe('https://x/r')
    expect(got[1]?.summaryUrl).toBeUndefined()
  })

  it('collectReviewerNotes reads skipped checks and quota messages', () => {
    const notes = collectReviewerNotes(
      [
        { name: 'CodeRabbit', appSlug: 'coderabbitai', status: 'completed', conclusion: 'skipped', title: 'Review skipped: manual review required' },
        { name: 'Qodo', appSlug: 'qodo', status: 'completed', conclusion: 'cancelled', title: null },
        { name: 'Sonar', appSlug: 'sonar', status: 'completed', conclusion: 'success', title: 'ok' },
      ],
      [
        { id: 1, login: 'coderabbitai[bot]', userType: 'Bot', body: '## Review limit reached', association: 'NONE', handled: 0 },
        { id: 2, login: 'greptile[bot]', userType: 'Bot', body: '<b>Rate limit exceeded</b>', association: 'NONE', handled: 0 },
        { id: 3, login: 'other[bot]', userType: 'Bot', body: 'Review limit reached', association: 'NONE', handled: 0 },
        { id: 4, login: 'other[bot]', userType: 'Bot', body: 'Review done', association: 'NONE', handled: 0 },
        { id: 5, login: 'alice', userType: 'User', body: 'review limit reached', association: 'NONE', handled: 0 },
        { id: 6, login: 'sonar[bot]', userType: 'Bot', body: '<!-- review limit reached -->Adds rate limiting', association: 'NONE', handled: 0 },
      ],
    )
    expect(notes).toEqual([
      { reviewer: 'coderabbitai', note: 'Review skipped: manual review required' },
      { reviewer: 'qodo', note: 'Its check on this commit was cancelled.' },
      { reviewer: 'greptile', note: 'It says it has hit its review limit for now.' },
    ])
  })

  it('summarize strips markup and shortens', () => {
    expect(summarize('<!-- x -->\n<details>hide</details>\n## **Use const**')).toBe('Use const')
    expect(summarize('')).toBe('')
    // CodeRabbit's current format: an icon, a severity tag line, then the bold title.
    expect(
      summarize(
        '<!-- x -->\n\n**<picture><img src="a.svg"></picture> Minor** · **Data Integrity** · **Quick win**\n\n**Exclude inherited properties.**\n\nDetails',
      ),
    ).toBe('Exclude inherited properties.')
    expect(summarize('<scr<script>ipt>alert(1)')).toBe('iptalert(1)')
    expect(summarize('ok <!-- never closed')).toBe('ok')
    expect(summarize('<details>never closed')).toBe('')
    expect(summarize('a > b')).toBe('a  b')
    expect(summarize('a'.repeat(150))).toHaveLength(100)
  })

  describe('changedSinceLastPass', () => {
    it('returns [] when the head passed', async () => {
      const api = fakeApi({ statuses: { [HEAD]: { state: 'success', description: '' } } })
      expect(await changedSinceLastPass(api, 7, HEAD, STATUS_CONTEXT)).toEqual([])
    })
    it('compares with the newest passing commit', async () => {
      const api = fakeApi({ statuses: { [OLD]: { state: 'success', description: '' } } })
      expect(await changedSinceLastPass(api, 7, HEAD, STATUS_CONTEXT)).toEqual(['src/a.ts'])
      expect(api.compareFiles).toHaveBeenCalledWith(OLD, HEAD)
    })
    it('returns null when nothing passed, and checks the head even if it is missing from the list', async () => {
      const api = fakeApi({ commits: [OLD] })
      expect(await changedSinceLastPass(api, 7, HEAD, STATUS_CONTEXT)).toBeNull()
      expect(api.getStatus).toHaveBeenCalledWith(HEAD, STATUS_CONTEXT)
    })
    it('scans at most MAX_COMMITS_TO_SCAN commits', async () => {
      const commits = Array.from({ length: 50 }, (_, i) => `c${i}`).concat(HEAD)
      const api = fakeApi({ commits })
      await changedSinceLastPass(api, 7, HEAD, STATUS_CONTEXT)
      expect(api.getStatus).toHaveBeenCalledTimes(MAX_COMMITS_TO_SCAN)
    })
  })
})

describe('runGate: real-world cases', () => {
  it('a skipped CodeRabbit check (repo not reviewed) does not end the round', async () => {
    const api = fakeApi({ checkRuns: [{ name: 'CodeRabbit', appSlug: 'coderabbitai', status: 'completed', conclusion: 'skipped', title: null }] })
    const r = await runGate(api, ctx(), config({ ai_reviewers: 'coderabbitai' }), log())
    expect(r.run).toBe(false)
    expect(r.reason).toContain('Waiting for coderabbitai')
  })
})

describe('runGate', () => {
  it('runs for non-PR events and posts pending on the pushed commit', async () => {
    const api = fakeApi()
    const r = await runGate(api, ctx({ prNumber: undefined, eventName: 'push' }), config(), log())
    expect(r.run).toBe(true)
    expect(api.setStatus).toHaveBeenCalledWith('merge', 'pending', STATUS_CONTEXT, expect.stringContaining('Not a pull request'), 'https://run')
  })

  it('holds with a new comment that lists open items, and links the status to it', async () => {
    const api = fakeApi({ reviews: [bot('coderabbitai[bot]')], threads: [thread()] })
    const r = await runGate(api, ctx(), config(), log())
    expect(r.run).toBe(false)
    expect(r.open).toHaveLength(1)
    expect(api.createComment).toHaveBeenCalledWith(7, expect.stringContaining('src/a.ts:4'))
    expect(api.setStatus).toHaveBeenCalledWith(HEAD, 'pending', STATUS_CONTEXT, '1 AI comment open. See the TurnGate comment.', 'https://x/new')
    expect(api.requestCopilotReview).not.toHaveBeenCalled()
  })

  it('edits the existing comment instead of posting another, and skips unchanged edits', async () => {
    const existing = { id: 3, body: 'old', url: 'https://x/c' }
    const api = fakeApi({ reviews: [bot('coderabbitai[bot]', OLD)], existingComment: existing })
    await runGate(api, ctx(), config(), log())
    expect(api.createComment).not.toHaveBeenCalled()
    expect(api.updateComment).toHaveBeenCalledWith(3, expect.stringContaining(COMMENT_MARKER))

    const body = (api.updateComment.mock.calls[0] as unknown as [number, string])[1]
    const same = fakeApi({ reviews: [bot('coderabbitai[bot]', OLD)], existingComment: { ...existing, body } })
    await runGate(same, ctx(), config(), log())
    expect(same.updateComment).not.toHaveBeenCalled()
  })

  it('runs when the round is over, without creating a comment', async () => {
    const api = fakeApi({ reviews: [bot('coderabbitai[bot]')], threads: [thread({ isOutdated: true }), thread({ isResolved: true })] })
    const r = await runGate(api, ctx(), config(), log())
    expect(r.run).toBe(true)
    expect(api.createComment).not.toHaveBeenCalled()
    expect(api.setStatus).toHaveBeenCalledWith(HEAD, 'pending', STATUS_CONTEXT, expect.stringContaining('running full CI'), 'https://run')
  })

  it('updates an existing comment to "running"', async () => {
    const api = fakeApi({ reviews: [bot('coderabbitai[bot]')], existingComment: { id: 3, body: 'old', url: 'https://x/c' } })
    await runGate(api, ctx(), config(), log())
    expect(api.updateComment).toHaveBeenCalledWith(3, expect.stringContaining('full CI is running'))
  })

  it('posts success and updates the comment when the code already passed', async () => {
    const api = fakeApi({
      statuses: { [HEAD]: { state: 'success', description: 'Full CI passed.' } },
      existingComment: { id: 3, body: 'old', url: 'https://x/c' },
    })
    const r = await runGate(api, ctx(), config(), log())
    expect(r.run).toBe(false)
    expect(api.setStatus).toHaveBeenCalledWith(HEAD, 'success', STATUS_CONTEXT, 'This commit already passed full CI.', 'https://x/c')
    expect(api.updateComment).toHaveBeenCalledWith(3, expect.stringContaining('passed'))
  })

  it('does nothing when full CI is already running for this commit', async () => {
    const api = fakeApi({ statuses: { [HEAD]: { state: 'pending', description: 'Review round finished: running full CI.' } } })
    const r = await runGate(api, ctx(), config(), log())
    expect(r.run).toBe(false)
    expect(api.setStatus).not.toHaveBeenCalled()
    expect(api.findComment).not.toHaveBeenCalled()
  })

  it('runs on the label and removes it', async () => {
    const api = fakeApi({ labels: [RUN_LABEL], threads: [thread()] })
    const r = await runGate(api, ctx(), config(), log())
    expect(r.run).toBe(true)
    expect(api.removeLabel).toHaveBeenCalledWith(7, RUN_LABEL)
  })

  it('asks Copilot to review once nothing is open and Copilot is the one missing', async () => {
    const api = fakeApi({ reviews: [bot('copilot-pull-request-reviewer[bot]', OLD)], threads: [thread({ isOutdated: true })] })
    await runGate(api, ctx(), config(), log())
    expect(api.requestCopilotReview).toHaveBeenCalledWith(7)
  })

  it('does not ask Copilot when a request is already pending', async () => {
    const api = fakeApi({ requestedBots: ['Copilot'] })
    const r = await runGate(api, ctx(), config(), log())
    expect(r.reason).toContain('Waiting for copilot')
    expect(api.requestCopilotReview).not.toHaveBeenCalled()
  })

  it('uses recent reviewers in auto mode and survives a failure to read them', async () => {
    const api = fakeApi({ recentBots: ['coderabbitai'] })
    expect((await runGate(api, ctx(), config(), log())).run).toBe(false)

    const l = log()
    const broken = fakeApi({ recentError: new Error('boom') })
    expect((await runGate(broken, ctx(), config(), l)).run).toBe(true)
    expect(l.warning).toHaveBeenCalledWith(expect.stringContaining('recent PR reviewers'))

    const listed = fakeApi()
    await runGate(listed, ctx(), config({ ai_reviewers: 'none' }), log())
    expect(listed.listRecentReviewerBots).not.toHaveBeenCalled()
  })

  it('warns instead of failing when it cannot write (fork PRs)', async () => {
    const l = log()
    const api = fakeApi({
      labels: [RUN_LABEL],
      setStatusError: new Error('403'),
      commentError: new Error('403'),
    })
    api.removeLabel.mockRejectedValueOnce(new Error('403'))
    const r = await runGate(api, ctx(), config(), l)
    expect(r.run).toBe(true)
    expect(l.warning).toHaveBeenCalledTimes(3)
  })
})

describe('runGate: /turngate run comments', () => {
  const cmd = (overrides: Partial<RunCommand> = {}): RunCommand => ({ commentId: 11, author: 'rashid', association: 'OWNER', ...overrides })
  const commentCtx = (overrides: Partial<EventContext> = {}) => ctx({ eventName: 'issue_comment', command: cmd(), ...overrides })

  it('runs full CI on the PR head, even with comments open, and reacts with a rocket', async () => {
    const api = fakeApi({ threads: [thread()], recentBots: ['coderabbitai'] })
    const r = await runGate(api, commentCtx(), config(), log())
    expect(r).toMatchObject({ run: true, sha: HEAD })
    expect(r.reason).toBe('/turngate run by @rashid: running full CI.')
    expect(api.reactToComment).toHaveBeenCalledWith(11, 'rocket')
    expect(api.getPull).toHaveBeenCalledTimes(1)
    expect(api.setStatus).toHaveBeenCalledWith(HEAD, 'pending', STATUS_CONTEXT, expect.stringContaining('/turngate run'), 'https://run')
  })

  it('ignores other comments and comments on issues', async () => {
    const api = fakeApi()
    expect(await runGate(api, commentCtx({ command: undefined }), config(), log())).toMatchObject({ run: false, sha: 'merge' })
    expect(await runGate(api, commentCtx({ prNumber: undefined }), config(), log())).toMatchObject({ run: false })
    expect(api.getPull).not.toHaveBeenCalled()
    expect(api.setStatus).not.toHaveBeenCalled()
  })

  it('refuses people without write access', async () => {
    const api = fakeApi()
    const r = await runGate(api, commentCtx({ command: cmd({ association: 'CONTRIBUTOR', author: 'eve' }) }), config(), log())
    expect(r.run).toBe(false)
    expect(r.reason).toContain('@eve needs write access')
    expect(api.reactToComment).toHaveBeenCalledWith(11, 'confused')
    expect(api.setStatus).not.toHaveBeenCalled()
  })

  it('refuses fork PRs', async () => {
    const api = fakeApi({ fromFork: true })
    const r = await runGate(api, commentCtx(), config(), log())
    expect(r.run).toBe(false)
    expect(r.reason).toContain('fork')
  })

  it('accepts members and collaborators', async () => {
    for (const association of ['MEMBER', 'COLLABORATOR']) {
      expect((await runGate(fakeApi(), commentCtx({ command: cmd({ association }) }), config(), log())).run).toBe(true)
    }
  })
})

describe('runGate: check_run events', () => {
  const checkCtx = (overrides: Partial<EventContext> = {}) => ctx({ eventName: 'check_run', sha: 'main-sha', ...overrides })
  const finished = { name: 'CodeRabbit', appSlug: 'coderabbitai', status: 'completed', conclusion: 'success', title: 'Finished' }

  it('a finished CodeRabbit check with no review ends the round and checks out the PR head', async () => {
    const api = fakeApi({ reviews: [bot('coderabbitai[bot]', OLD)], checkRuns: [finished] })
    const r = await runGate(api, checkCtx(), config({ ai_reviewers: 'coderabbitai' }), log())
    expect(r).toMatchObject({ run: true, sha: HEAD, statusSha: HEAD })
  })

  it('still holds while comments are open', async () => {
    const api = fakeApi({ checkRuns: [finished], threads: [thread()] })
    expect((await runGate(api, checkCtx(), config({ ai_reviewers: 'coderabbitai' }), log())).run).toBe(false)
  })

  it('does nothing without a PR or for fork PRs', async () => {
    const none = fakeApi()
    expect(await runGate(none, checkCtx({ prNumber: undefined }), config(), log())).toMatchObject({ run: false, sha: 'main-sha' })
    expect(none.setStatus).not.toHaveBeenCalled()
    const fork = fakeApi({ fromFork: true, checkRuns: [finished] })
    expect((await runGate(fork, checkCtx(), config({ ai_reviewers: 'coderabbitai' }), log())).run).toBe(false)
    expect(fork.setStatus).not.toHaveBeenCalled()
  })
})

describe('runGate: lost /turngate run comments', () => {
  const lost = (overrides: Partial<IssueComment> = {}): IssueComment => ({
    id: 21,
    login: 'rashid',
    userType: 'User',
    body: '/turngate run',
    association: 'OWNER',
    handled: 0,
    ...overrides,
  })

  it('the next run picks up an unanswered command and marks it handled', async () => {
    const api = fakeApi({ reviews: [bot('coderabbitai[bot]', OLD)], comments: [lost(), lost({ id: 22, handled: 1 }), lost({ id: 23, association: 'NONE' })] })
    const r = await runGate(api, ctx(), config(), log())
    expect(r.run).toBe(true)
    expect(r.reason).toBe('/turngate run by @rashid: running full CI.')
    expect(api.reactToComment).toHaveBeenCalledTimes(1)
    expect(api.reactToComment).toHaveBeenCalledWith(21, 'rocket')
  })

  it('ignores unanswered commands on fork PRs', async () => {
    const api = fakeApi({ fromFork: true, reviews: [bot('coderabbitai[bot]', OLD)], comments: [lost()] })
    expect((await runGate(api, ctx(), config(), log())).run).toBe(false)
    expect(api.reactToComment).not.toHaveBeenCalled()
  })

  it('does not rerun full CI on a commit that already failed', async () => {
    const api = fakeApi({ reviews: [bot('coderabbitai[bot]')], statuses: { [HEAD]: { state: 'failure', description: 'Full CI failed.' } } })
    const r = await runGate(api, ctx(), config(), log())
    expect(r.run).toBe(false)
    expect(api.setStatus).not.toHaveBeenCalled()
  })

  it('returns the commit the status was posted on', async () => {
    const r = await runGate(fakeApi(), ctx(), config(), log())
    expect(r).toMatchObject({ sha: 'merge', statusSha: HEAD })
  })
})

describe('runReport', () => {
  it('posts on the commit that ran, and leaves the comment alone once a newer commit exists', async () => {
    const api = fakeApi({ existingComment: { id: 3, body: 'x', url: 'https://x/c' } })
    await runReport(api, ctx(), config({ job_status: 'cancelled' }), log(), true, OLD)
    expect(api.setStatus).toHaveBeenCalledWith(OLD, 'pending', STATUS_CONTEXT, expect.stringContaining('cancelled'), 'https://run')
    expect(api.updateComment).not.toHaveBeenCalled()
  })

  it('does nothing when the gate did not start full CI', async () => {
    const api = fakeApi()
    await runReport(api, ctx(), config({ job_status: 'success' }), log(), false)
    expect(api.setStatus).not.toHaveBeenCalled()
  })

  it.each([
    ['success', 'success'],
    ['failure', 'failure'],
    ['cancelled', 'pending'],
  ])('job %s posts %s on the PR head and updates the comment', async (job, state) => {
    const api = fakeApi({ existingComment: { id: 3, body: 'x', url: 'https://x/c' } })
    await runReport(api, ctx(), config({ job_status: job }), log(), true)
    expect(api.setStatus).toHaveBeenCalledWith(HEAD, state, STATUS_CONTEXT, expect.any(String), 'https://x/c')
    expect(api.updateComment).toHaveBeenCalled()
    expect(api.createComment).not.toHaveBeenCalled()
  })

  it('posts on the pushed commit outside PRs', async () => {
    const api = fakeApi()
    await runReport(api, ctx({ prNumber: undefined }), config({ job_status: 'success' }), log(), true)
    expect(api.setStatus).toHaveBeenCalledWith('merge', 'success', STATUS_CONTEXT, 'Full CI passed.', 'https://run')
    expect(api.findComment).not.toHaveBeenCalled()
  })

  it('cancelled status no longer says "running", so the next event can start a run', () => {
    expect(summarizeJobStatus('cancelled').description).not.toContain('running full CI')
  })

  it('rejects anything but a job status', () => {
    expect(() => summarizeJobStatus('maybe')).toThrow('job_status')
  })
})
