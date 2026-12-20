import { describe, expect, it, vi } from 'vitest'
import { createApi, RECENT_PRS } from '../src/octokit.js'

function fakeOctokit(data: Record<string, unknown> = {}) {
  const rest = {
    pulls: {
      get: vi.fn(async () => ({ data: data.pull })),
      listReviews: vi.fn(),
      listCommits: vi.fn(),
    },
    issues: {
      listComments: vi.fn(),
      createComment: vi.fn(async () => ({ data: data.created })),
      updateComment: vi.fn(async () => ({})),
      removeLabel: vi.fn(async () => ({})),
      deleteComment: vi.fn(async () => ({})),
    },
    reactions: { createForIssueComment: vi.fn(async () => ({})) },
    checks: { listForRef: vi.fn(async () => ({ data: data.checks })) },
    repos: {
      listCommitStatusesForRef: vi.fn(async () => ({ data: data.statuses })),
      compareCommitsWithBasehead: vi.fn(async () => ({ data: data.compare })),
      createCommitStatus: vi.fn(async () => ({})),
    },
  }
  const paginate = vi.fn(async (method: unknown) => {
    if (method === rest.pulls.listReviews) return data.reviews
    if (method === rest.pulls.listCommits) return data.commits
    if (method === rest.issues.listComments) return data.issueComments
    throw new Error('unexpected paginate')
  })
  const pages = (data.graphql as unknown[] | undefined) ?? []
  const graphql = vi.fn(async () => pages.shift())
  const request = vi.fn(async () => ({}))
  const octokit = { rest, paginate, graphql, request }
  const api = createApi(octokit as unknown as Parameters<typeof createApi>[0], 'o', 'r')
  return { api, rest, graphql, request }
}

const threadsPage = (nodes: unknown[], next: string | null) => ({
  repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes } } },
})

describe('createApi', () => {
  it('getPull maps fields, requested bots and draft default', async () => {
    const { api } = fakeOctokit({
      pull: {
        number: 3,
        draft: undefined,
        head: { sha: 's', repo: { full_name: 'o/r' } },
        labels: [{ name: 'x' }],
        requested_reviewers: [{ login: 'Copilot', type: 'Bot' }, { login: 'alice', type: 'User' }],
      },
    })
    expect(await api.getPull(3)).toEqual({ number: 3, draft: false, headSha: 's', labels: ['x'], fromFork: false, requestedBots: ['Copilot'] })
  })

  it('getPull handles a missing reviewer list', async () => {
    const { api } = fakeOctokit({ pull: { number: 3, draft: true, head: { sha: 's', repo: null }, labels: [], requested_reviewers: null } })
    const pull = await api.getPull(3)
    expect(pull.requestedBots).toEqual([])
    expect(pull.fromFork).toBe(true)
  })

  it('listReviews maps users and missing fields', async () => {
    const { api } = fakeOctokit({
      reviews: [
        { user: { login: 'bot[bot]', type: 'Bot' }, commit_id: 'c', state: 'COMMENTED', body: 'Summary', html_url: 'r1' },
        { user: null, commit_id: null, state: 'APPROVED', body: null, html_url: null },
      ],
    })
    expect(await api.listReviews(1)).toEqual([
      { login: 'bot[bot]', userType: 'Bot', commitId: 'c', state: 'COMMENTED', body: 'Summary', url: 'r1' },
      { login: '', userType: 'User', commitId: null, state: 'APPROVED', body: '', url: '' },
    ])
  })

  it('listReviewThreads pages through threads and maps the first comment', async () => {
    const node = (line: number | null) => ({
      isResolved: false,
      isOutdated: true,
      path: 'a.ts',
      line,
      originalLine: 9,
      comments: { nodes: [{ author: { login: 'coderabbitai', __typename: 'Bot' }, body: 'b', url: 'u' }] },
    })
    const empty = { isResolved: true, isOutdated: false, path: 'b.ts', line: 1, originalLine: 1, comments: { nodes: [] } }
    const { api, graphql } = fakeOctokit({ graphql: [threadsPage([node(2)], 'next'), threadsPage([node(null), empty], null)] })
    const got = await api.listReviewThreads(5)
    expect(got).toEqual([
      { isResolved: false, isOutdated: true, path: 'a.ts', line: 2, author: 'coderabbitai', body: 'b', url: 'u' },
      { isResolved: false, isOutdated: true, path: 'a.ts', line: 9, author: 'coderabbitai', body: 'b', url: 'u' },
      { isResolved: true, isOutdated: false, path: 'b.ts', line: 1, author: '', body: '', url: '' },
    ])
    expect(graphql).toHaveBeenLastCalledWith(expect.any(String), { owner: 'o', repo: 'r', n: 5, cursor: 'next' })
  })

  it('listRecentReviewerBots keeps bot reviewers only', async () => {
    const page = {
      repository: {
        pullRequests: {
          nodes: [
            { reviews: { nodes: [{ author: { login: 'coderabbitai', __typename: 'Bot' } }, { author: { login: 'al', __typename: 'User' } }] } },
            { reviews: { nodes: [{ author: null }, { author: { login: 'copilot-pull-request-reviewer', __typename: 'Bot' } }] } },
          ],
        },
      },
    }
    const { api, graphql } = fakeOctokit({ graphql: [page] })
    expect(await api.listRecentReviewerBots()).toEqual(['coderabbitai', 'copilot-pull-request-reviewer'])
    expect(graphql).toHaveBeenCalledWith(expect.any(String), { owner: 'o', repo: 'r', count: RECENT_PRS })
  })

  it('listCheckRuns maps app slugs', async () => {
    const { api } = fakeOctokit({
      checks: { check_runs: [
          { name: 'CodeRabbit', app: { slug: 'coderabbitai' }, status: 'completed', conclusion: 'success', output: { title: 'Finished' } },
          { name: 'x', app: null, status: 'queued', conclusion: null },
        ] },
    })
    expect(await api.listCheckRuns('s')).toEqual([
      { name: 'CodeRabbit', appSlug: 'coderabbitai', status: 'completed', conclusion: 'success', title: 'Finished' },
      { name: 'x', appSlug: '', status: 'queued', conclusion: null, title: null },
    ])
  })

  it('listPullCommitShas returns SHAs', async () => {
    const { api } = fakeOctokit({ commits: [{ sha: 'a' }, { sha: 'b' }] })
    expect(await api.listPullCommitShas(1)).toEqual(['a', 'b'])
  })

  it('getStatus returns the newest matching context', async () => {
    const { api } = fakeOctokit({
      statuses: [
        { context: 'other', state: 'failure', description: 'x' },
        { context: 'turngate', state: 'success', description: null },
        { context: 'turngate', state: 'pending', description: 'old' },
      ],
    })
    expect(await api.getStatus('s', 'turngate')).toEqual({ state: 'success', description: '' })
    expect(await api.getStatus('s', 'missing')).toBeUndefined()
  })

  it('compareFiles includes renames and gives up on huge diffs', async () => {
    const { api } = fakeOctokit({ compare: { files: [{ filename: 'a' }, { filename: 'b', previous_filename: 'c' }] } })
    expect(await api.compareFiles('x', 'y')).toEqual(['a', 'b', 'c'])
    const big = fakeOctokit({ compare: { files: Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}` })) } })
    expect(await big.api.compareFiles('x', 'y')).toBeNull()
    const none = fakeOctokit({ compare: {} })
    expect(await none.api.compareFiles('x', 'y')).toEqual([])
  })

  it('setStatus truncates long descriptions', async () => {
    const { api, rest } = fakeOctokit()
    await api.setStatus('s', 'pending', 'turngate', 'x'.repeat(200), 'u')
    const arg = (rest.repos.createCommitStatus.mock.calls[0] as unknown as [{ description: string }])[0]
    expect(arg.description).toHaveLength(140)
    await api.setStatus('s', 'success', 'turngate', 'short')
    expect(rest.repos.createCommitStatus).toHaveBeenLastCalledWith(expect.objectContaining({ description: 'short', target_url: undefined }))
  })

  it('finds, creates and updates the PR comment', async () => {
    const { api, rest } = fakeOctokit({
      issueComments: [
        { id: 1, body: null, html_url: 'u1' },
        { id: 2, body: 'hi <!-- turngate -->', html_url: 'u2' },
      ],
      created: { id: 5, body: null, html_url: 'u5' },
    })
    expect(await api.findComment(1, '<!-- turngate -->')).toEqual({ id: 2, body: 'hi <!-- turngate -->', url: 'u2' })
    expect(await api.findComment(1, 'nope')).toBeUndefined()
    expect(await api.createComment(1, 'b')).toEqual({ id: 5, body: '', url: 'u5' })
    await api.updateComment(2, 'new')
    expect(rest.issues.updateComment).toHaveBeenCalledWith({ owner: 'o', repo: 'r', comment_id: 2, body: 'new' })
  })

  it('lists and deletes PR comments', async () => {
    const { api, rest } = fakeOctokit({
      issueComments: [
        { id: 1, body: null, user: null },
        { id: 2, body: 'hi', user: { login: 'coderabbitai[bot]', type: 'Bot' } },
      ],
    })
    expect(await api.listComments(1)).toEqual([
      { id: 1, login: '', userType: 'User', body: '' },
      { id: 2, login: 'coderabbitai[bot]', userType: 'Bot', body: 'hi' },
    ])
    await api.deleteComment(2)
    expect(rest.issues.deleteComment).toHaveBeenCalledWith({ owner: 'o', repo: 'r', comment_id: 2 })
  })

  it('removes labels and requests Copilot reviews', async () => {
    const { api, rest, request } = fakeOctokit()
    await api.removeLabel(4, 'turngate:run')
    expect(rest.issues.removeLabel).toHaveBeenCalledWith({ owner: 'o', repo: 'r', issue_number: 4, name: 'turngate:run' })
    await api.reactToComment(8, 'rocket')
    expect(rest.reactions.createForIssueComment).toHaveBeenCalledWith({ owner: 'o', repo: 'r', comment_id: 8, content: 'rocket' })
    await api.requestCopilotReview(4)
    expect(request).toHaveBeenCalledWith('POST /repos/{owner}/{repo}/pulls/{pull_number}/copilot-code-review', {
      owner: 'o',
      repo: 'r',
      pull_number: 4,
    })
  })
})
