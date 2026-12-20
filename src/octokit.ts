import type { getOctokit } from '@actions/github'
import type { GitHubApi, RawThread } from './github.js'

type Octokit = ReturnType<typeof getOctokit>

/** Largest file list the compare API returns; beyond this, the list may be cut. */
const COMPARE_FILE_LIMIT = 300

/** How many recently merged PRs to look at when detecting AI reviewers. */
export const RECENT_PRS = 10

interface Author {
  login: string
  __typename: string
}

interface ThreadsPage {
  repository: {
    pullRequest: {
      reviewThreads: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null }
        nodes: {
          isResolved: boolean
          isOutdated: boolean
          path: string
          line: number | null
          originalLine: number | null
          comments: { nodes: { author: Author | null; body: string; url: string }[] }
        }[]
      }
    }
  }
}

interface RecentPage {
  repository: { pullRequests: { nodes: { reviews: { nodes: { author: Author | null }[] } }[] } }
}

const THREADS_QUERY = `query($owner: String!, $repo: String!, $n: Int!, $cursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $n) {
      reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          isResolved isOutdated path line originalLine
          comments(first: 1) { nodes { author { login __typename } body url } }
        }
      }
    }
  }
}`

const RECENT_QUERY = `query($owner: String!, $repo: String!, $count: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequests(states: MERGED, first: $count, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { reviews(first: 50) { nodes { author { login __typename } } } }
    }
  }
}`

export function createApi(octokit: Octokit, owner: string, repo: string): GitHubApi {
  const base = { owner, repo }
  return {
    async getPull(n) {
      const { data } = await octokit.rest.pulls.get({ ...base, pull_number: n })
      return {
        number: data.number,
        draft: data.draft ?? false,
        headSha: data.head.sha,
        labels: data.labels.map((l) => l.name),
        fromFork: data.head.repo?.full_name !== `${owner}/${repo}`,
        requestedBots: (data.requested_reviewers ?? []).filter((u) => u.type === 'Bot').map((u) => u.login),
      }
    },

    async listReviews(n) {
      const reviews = await octokit.paginate(octokit.rest.pulls.listReviews, { ...base, pull_number: n, per_page: 100 })
      return reviews.map((r) => ({
        login: r.user?.login ?? '',
        userType: r.user?.type ?? 'User',
        commitId: r.commit_id ?? null,
        state: r.state,
        body: r.body ?? '',
        url: r.html_url ?? '',
      }))
    },

    async listReviewThreads(n) {
      const out: RawThread[] = []
      let cursor: string | null = null
      do {
        const page: ThreadsPage = await octokit.graphql<ThreadsPage>(THREADS_QUERY, { ...base, n, cursor })
        const threads = page.repository.pullRequest.reviewThreads
        for (const t of threads.nodes) {
          const first = t.comments.nodes[0]
          out.push({
            isResolved: t.isResolved,
            isOutdated: t.isOutdated,
            path: t.path,
            line: t.line ?? t.originalLine,
            author: first?.author?.login ?? '',
            body: first?.body ?? '',
            url: first?.url ?? '',
          })
        }
        cursor = threads.pageInfo.hasNextPage ? threads.pageInfo.endCursor : null
      } while (cursor)
      return out
    },

    async listRecentReviewerBots() {
      const page = await octokit.graphql<RecentPage>(RECENT_QUERY, { ...base, count: RECENT_PRS })
      const bots = new Set<string>()
      for (const pr of page.repository.pullRequests.nodes) {
        for (const r of pr.reviews.nodes) if (r.author?.__typename === 'Bot') bots.add(r.author.login)
      }
      return [...bots].sort()
    },

    async listCheckRuns(sha) {
      const { data } = await octokit.rest.checks.listForRef({ ...base, ref: sha, per_page: 100 })
      return data.check_runs.map((c) => ({
        name: c.name,
        appSlug: c.app?.slug ?? '',
        status: c.status,
        conclusion: c.conclusion ?? null,
        title: c.output?.title ?? null,
      }))
    },

    async listPullCommitShas(n) {
      const commits = await octokit.paginate(octokit.rest.pulls.listCommits, { ...base, pull_number: n, per_page: 100 })
      return commits.map((c) => c.sha)
    },

    async getStatus(sha, context) {
      const { data } = await octokit.rest.repos.listCommitStatusesForRef({ ...base, ref: sha, per_page: 100 })
      // Newest first: the first match is the current state.
      const match = data.find((s) => s.context === context)
      return match ? { state: match.state, description: match.description ?? '' } : undefined
    },

    async compareFiles(baseSha, headSha) {
      const { data } = await octokit.rest.repos.compareCommitsWithBasehead({
        ...base,
        basehead: `${baseSha}...${headSha}`,
        per_page: COMPARE_FILE_LIMIT,
      })
      const files = data.files ?? []
      if (files.length >= COMPARE_FILE_LIMIT) return null
      return files.flatMap((f) => (f.previous_filename ? [f.filename, f.previous_filename] : [f.filename]))
    },

    async setStatus(sha, state, context, description, targetUrl) {
      await octokit.rest.repos.createCommitStatus({
        ...base,
        sha,
        state,
        context,
        // GitHub limits status descriptions to 140 characters.
        description: description.length > 140 ? `${description.slice(0, 137)}...` : description,
        target_url: targetUrl,
      })
    },

    async findComment(n, marker) {
      const comments = await octokit.paginate(octokit.rest.issues.listComments, { ...base, issue_number: n, per_page: 100 })
      const match = comments.find((c) => c.body?.includes(marker))
      return match ? { id: match.id, body: match.body ?? '', url: match.html_url } : undefined
    },

    async listComments(n) {
      const comments = await octokit.paginate(octokit.rest.issues.listComments, { ...base, issue_number: n, per_page: 100 })
      return comments.map((c) => ({
        id: c.id,
        login: c.user?.login ?? '',
        userType: c.user?.type ?? 'User',
        body: c.body ?? '',
        association: c.author_association ?? 'NONE',
        handled: (c.reactions?.rocket ?? 0) + (c.reactions?.confused ?? 0),
      }))
    },


    async createComment(n, body) {
      const { data } = await octokit.rest.issues.createComment({ ...base, issue_number: n, body })
      return { id: data.id, body: data.body ?? '', url: data.html_url }
    },

    async updateComment(id, body) {
      await octokit.rest.issues.updateComment({ ...base, comment_id: id, body })
    },

    async removeLabel(n, label) {
      await octokit.rest.issues.removeLabel({ ...base, issue_number: n, name: label })
    },

    async reactToComment(commentId, content) {
      await octokit.rest.reactions.createForIssueComment({ ...base, comment_id: commentId, content })
    },

    async requestCopilotReview(n) {
      await octokit.request('POST /repos/{owner}/{repo}/pulls/{pull_number}/copilot-code-review', { ...base, pull_number: n })
    },
  }
}
