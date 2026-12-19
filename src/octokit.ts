import type { getOctokit } from '@actions/github'
import type { GitHubApi } from './github.js'

type Octokit = ReturnType<typeof getOctokit>

/** Largest file list the compare API returns; beyond this, the list may be cut. */
const COMPARE_FILE_LIMIT = 300

export function createApi(octokit: Octokit, owner: string, repo: string): GitHubApi {
  const base = { owner, repo }
  return {
    async getPull(n) {
      const { data } = await octokit.rest.pulls.get({ ...base, pull_number: n })
      return {
        number: data.number,
        draft: data.draft ?? false,
        headSha: data.head.sha,
        headRef: data.head.ref,
        labels: data.labels.map((l) => l.name),
      }
    },

    async listReviews(n) {
      const reviews = await octokit.paginate(octokit.rest.pulls.listReviews, { ...base, pull_number: n, per_page: 100 })
      return reviews.map((r) => ({
        id: r.id,
        login: r.user?.login ?? '',
        userType: r.user?.type ?? 'User',
        commitId: r.commit_id ?? null,
        state: r.state,
        body: r.body ?? null,
      }))
    },

    async listReviewComments(n) {
      const comments = await octokit.paginate(octokit.rest.pulls.listReviewComments, {
        ...base,
        pull_number: n,
        per_page: 100,
      })
      return comments.map((c) => ({ login: c.user?.login ?? '', commitId: c.commit_id ?? null }))
    },

    async listIssueComments(n) {
      const comments = await octokit.paginate(octokit.rest.issues.listComments, { ...base, issue_number: n, per_page: 100 })
      return comments.map((c) => ({
        login: c.user?.login ?? '',
        userType: c.user?.type ?? 'User',
        createdAt: new Date(c.created_at),
      }))
    },

    async listCheckRuns(sha) {
      const { data } = await octokit.rest.checks.listForRef({ ...base, ref: sha, per_page: 100 })
      return data.check_runs.map((c) => ({ name: c.name, appSlug: c.app?.slug ?? '', status: c.status }))
    },

    async listStatuses(sha) {
      const { data } = await octokit.rest.repos.getCombinedStatusForRef({ ...base, ref: sha, per_page: 100 })
      return data.statuses.map((st) => ({ context: st.context, state: st.state }))
    },

    async listPullCommitShas(n) {
      const commits = await octokit.paginate(octokit.rest.pulls.listCommits, { ...base, pull_number: n, per_page: 100 })
      return commits.map((c) => c.sha)
    },

    async getCommitDate(sha) {
      const { data } = await octokit.rest.repos.getCommit({ ...base, ref: sha })
      const date = data.commit.committer?.date ?? data.commit.author?.date
      return date ? new Date(date) : new Date()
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

    async requestReviewers(n, reviewers) {
      await octokit.rest.pulls.requestReviewers({ ...base, pull_number: n, reviewers })
    },

    async listOpenPulls() {
      const pulls = await octokit.paginate(octokit.rest.pulls.list, { ...base, state: 'open', per_page: 100 })
      return pulls.map((p) => ({
        number: p.number,
        draft: p.draft ?? false,
        headSha: p.head.sha,
        headRef: p.head.ref,
        fromFork: p.head.repo?.full_name !== `${owner}/${repo}`,
      }))
    },

    async dispatchWorkflow(workflow, ref, inputs) {
      await octokit.rest.actions.createWorkflowDispatch({ ...base, workflow_id: workflow, ref, inputs })
    },
  }
}
