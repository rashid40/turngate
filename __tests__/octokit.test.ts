import { describe, expect, it, vi } from 'vitest'
import { createApi } from '../src/octokit.js'

function fakeOctokit(data: Record<string, unknown> = {}) {
  const rest = {
    pulls: {
      get: vi.fn(async () => ({ data: data.pull })),
      listReviews: vi.fn(),
      listReviewComments: vi.fn(),
      listCommits: vi.fn(),
      requestReviewers: vi.fn(async () => ({})),
      list: vi.fn(),
    },
    actions: {
      createWorkflowDispatch: vi.fn(async () => ({})),
    },
    issues: {
      listComments: vi.fn(),
    },
    checks: {
      listForRef: vi.fn(async () => ({ data: data.checks })),
    },
    repos: {
      getCommit: vi.fn(async () => ({ data: data.commit })),
      listCommitStatusesForRef: vi.fn(async () => ({ data: data.statuses })),
      compareCommitsWithBasehead: vi.fn(async () => ({ data: data.compare })),
      createCommitStatus: vi.fn(async () => ({})),
      getCombinedStatusForRef: vi.fn(async () => ({ data: data.combined })),
    },
  }
  const paginate = vi.fn(async (method: unknown) => {
    if (method === rest.pulls.listReviews) return data.reviews
    if (method === rest.pulls.listReviewComments) return data.comments
    if (method === rest.pulls.listCommits) return data.commits
    if (method === rest.issues.listComments) return data.issueComments
    if (method === rest.pulls.list) return data.pulls
    throw new Error('unexpected paginate')
  })
  const octokit = { rest, paginate }
  // The adapter only touches the members above.
  const api = createApi(octokit as unknown as Parameters<typeof createApi>[0], 'o', 'r')
  return { api, rest, paginate }
}

describe('createApi', () => {
  it('getPull maps fields and defaults draft to false', async () => {
    const { api, rest } = fakeOctokit({
      pull: { number: 3, draft: undefined, head: { sha: 's', ref: 'feat' }, labels: [{ name: 'x' }] },
    })
    expect(await api.getPull(3)).toEqual({ number: 3, draft: false, headSha: 's', headRef: 'feat', labels: ['x'] })
    expect(rest.pulls.get).toHaveBeenCalledWith({ owner: 'o', repo: 'r', pull_number: 3 })
  })

  it('listReviews maps users and missing fields', async () => {
    const { api } = fakeOctokit({
      reviews: [
        { id: 1, user: { login: 'bot[bot]', type: 'Bot' }, commit_id: 'c', state: 'COMMENTED', body: 'hi' },
        { id: 2, user: null, commit_id: null, state: 'APPROVED', body: null },
      ],
    })
    expect(await api.listReviews(1)).toEqual([
      { id: 1, login: 'bot[bot]', userType: 'Bot', commitId: 'c', state: 'COMMENTED', body: 'hi' },
      { id: 2, login: '', userType: 'User', commitId: null, state: 'APPROVED', body: null },
    ])
  })

  it('listReviewComments maps author and commit', async () => {
    const { api } = fakeOctokit({ comments: [{ user: { login: 'bot[bot]' }, commit_id: 'c' }, { user: null }] })
    expect(await api.listReviewComments(1)).toEqual([
      { login: 'bot[bot]', commitId: 'c' },
      { login: '', commitId: null },
    ])
  })

  it('listIssueComments maps author, type and time', async () => {
    const { api } = fakeOctokit({
      issueComments: [
        { user: { login: 'qodo[bot]', type: 'Bot' }, created_at: '2026-01-01T00:00:00Z' },
        { user: null, created_at: '2026-01-02T00:00:00Z' },
      ],
    })
    expect(await api.listIssueComments(1)).toEqual([
      { login: 'qodo[bot]', userType: 'Bot', createdAt: new Date('2026-01-01T00:00:00Z') },
      { login: '', userType: 'User', createdAt: new Date('2026-01-02T00:00:00Z') },
    ])
  })

  it('listCheckRuns maps name, app and status', async () => {
    const { api } = fakeOctokit({
      checks: {
        check_runs: [
          { name: 'CodeRabbit', app: { slug: 'coderabbitai' }, status: 'completed' },
          { name: 'x', app: null, status: 'queued' },
        ],
      },
    })
    expect(await api.listCheckRuns('s')).toEqual([
      { name: 'CodeRabbit', appSlug: 'coderabbitai', status: 'completed' },
      { name: 'x', appSlug: '', status: 'queued' },
    ])
  })

  it('listStatuses maps context and state', async () => {
    const { api } = fakeOctokit({ combined: { statuses: [{ context: 'Sonar', state: 'success' }] } })
    expect(await api.listStatuses('s')).toEqual([{ context: 'Sonar', state: 'success' }])
  })

  it('listPullCommitShas', async () => {
    const { api } = fakeOctokit({ commits: [{ sha: 'a' }, { sha: 'b' }] })
    expect(await api.listPullCommitShas(1)).toEqual(['a', 'b'])
  })

  it('getCommitDate prefers committer, then author, then now', async () => {
    expect(
      await fakeOctokit({ commit: { commit: { committer: { date: '2026-01-01T00:00:00Z' } } } }).api.getCommitDate('s'),
    ).toEqual(new Date('2026-01-01T00:00:00Z'))
    expect(
      await fakeOctokit({ commit: { commit: { committer: null, author: { date: '2026-02-01T00:00:00Z' } } } }).api.getCommitDate('s'),
    ).toEqual(new Date('2026-02-01T00:00:00Z'))
    const d = await fakeOctokit({ commit: { commit: {} } }).api.getCommitDate('s')
    expect(d).toBeInstanceOf(Date)
  })

  it('getStatus returns the newest matching context', async () => {
    const { api } = fakeOctokit({
      statuses: [
        { context: 'other', state: 'failure' },
        { context: 'turngate', state: 'success', description: 'Full CI passed.' },
        { context: 'turngate', state: 'pending', description: null },
      ],
    })
    expect(await api.getStatus('s', 'turngate')).toEqual({ state: 'success', description: 'Full CI passed.' })
    expect(await api.getStatus('s', 'missing')).toBeUndefined()
    const { api: api2 } = fakeOctokit({ statuses: [{ context: 'turngate', state: 'pending', description: null }] })
    expect(await api2.getStatus('s', 'turngate')).toEqual({ state: 'pending', description: '' })
  })

  it('compareFiles includes renamed paths and gives up on huge diffs', async () => {
    const small = fakeOctokit({ compare: { files: [{ filename: 'a' }, { filename: 'b', previous_filename: 'old/b' }] } })
    expect(await small.api.compareFiles('x', 'y')).toEqual(['a', 'b', 'old/b'])
    expect(small.rest.repos.compareCommitsWithBasehead).toHaveBeenCalledWith(
      expect.objectContaining({ basehead: 'x...y' }),
    )

    const huge = fakeOctokit({ compare: { files: Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}` })) } })
    expect(await huge.api.compareFiles('x', 'y')).toBeNull()

    expect(await fakeOctokit({ compare: {} }).api.compareFiles('x', 'y')).toEqual([])
  })

  it('setStatus truncates long descriptions to 140 characters', async () => {
    const { api, rest } = fakeOctokit()
    await api.setStatus('s', 'pending', 'turngate', 'x'.repeat(200), 'u')
    const calls = rest.repos.createCommitStatus.mock.calls as unknown as Array<[{ description: string }]>
    expect(calls[0]?.[0].description).toHaveLength(140)
    await api.setStatus('s', 'success', 'turngate', 'short')
    expect(rest.repos.createCommitStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({ description: 'short', target_url: undefined }),
    )
  })

  it('requestReviewers', async () => {
    const { api, rest } = fakeOctokit()
    await api.requestReviewers(4, ['a'])
    expect(rest.pulls.requestReviewers).toHaveBeenCalledWith({ owner: 'o', repo: 'r', pull_number: 4, reviewers: ['a'] })
  })

  it('listOpenPulls marks fork PRs', async () => {
    const { api } = fakeOctokit({
      pulls: [
        { number: 1, draft: false, head: { sha: 'a', ref: 'x', repo: { full_name: 'o/r' } } },
        { number: 2, draft: undefined, head: { sha: 'b', ref: 'y', repo: { full_name: 'fork/r' } } },
        { number: 3, draft: true, head: { sha: 'c', ref: 'z', repo: null } },
      ],
    })
    expect(await api.listOpenPulls()).toEqual([
      { number: 1, draft: false, headSha: 'a', headRef: 'x', fromFork: false },
      { number: 2, draft: false, headSha: 'b', headRef: 'y', fromFork: true },
      { number: 3, draft: true, headSha: 'c', headRef: 'z', fromFork: true },
    ])
  })

  it('dispatchWorkflow', async () => {
    const { api, rest } = fakeOctokit()
    await api.dispatchWorkflow('ci.yml', 'main', { pr: '3' })
    expect(rest.actions.createWorkflowDispatch).toHaveBeenCalledWith({
      owner: 'o',
      repo: 'r',
      workflow_id: 'ci.yml',
      ref: 'main',
      inputs: { pr: '3' },
    })
  })
})
