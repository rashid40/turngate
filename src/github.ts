import { normalizeLogin } from './config.js'
import type { Review } from './decide.js'

/**
 * The small slice of the GitHub REST API that TurnGate uses.
 * Kept as an interface so the logic can be tested with a fake.
 */
export interface GitHubApi {
  getPull(n: number): Promise<PullInfo>
  listReviews(n: number): Promise<RawReview[]>
  /** Inline review comments on the PR, with the review each belongs to. */
  listReviewCommentReviewIds(n: number): Promise<number[]>
  /** PR commit SHAs, oldest first. */
  listPullCommitShas(n: number): Promise<string[]>
  getCommitDate(sha: string): Promise<Date>
  /** Latest state and description of our status context on a commit, or undefined. */
  getStatus(sha: string, context: string): Promise<StatusInfo | undefined>
  /** Files changed between two commits, or null if the list is incomplete. */
  compareFiles(base: string, head: string): Promise<string[] | null>
  setStatus(sha: string, state: 'pending' | 'success' | 'failure', context: string, description: string, targetUrl?: string): Promise<void>
  requestReviewers(n: number, reviewers: string[]): Promise<void>
  listOpenPulls(): Promise<OpenPull[]>
  dispatchWorkflow(workflow: string, ref: string, inputs: Record<string, string>): Promise<void>
}

export interface StatusInfo {
  state: string
  description: string
}

export interface OpenPull {
  number: number
  draft: boolean
  headSha: string
  headRef: string
  /** True when the PR comes from a fork; the sweep can't start CI on those. */
  fromFork: boolean
}

export interface PullInfo {
  number: number
  draft: boolean
  headSha: string
  labels: string[]
}

export interface RawReview {
  id: number
  login: string
  userType: string
  commitId: string | null
  state: string
  body: string | null
}

/** How many recent PR commits to search for the last passing one. */
export const MAX_COMMITS_TO_SCAN = 20

export function toReviews(raw: readonly RawReview[], commentReviewIds: readonly number[]): Review[] {
  const counts = new Map<number, number>()
  for (const id of commentReviewIds) counts.set(id, (counts.get(id) ?? 0) + 1)
  return raw
    .filter((r) => r.commitId !== null && r.state !== 'PENDING' && r.state !== 'DISMISSED')
    .map((r) => ({
      reviewer: normalizeLogin(r.login),
      isBot: r.userType === 'Bot',
      commitId: r.commitId as string,
      state: r.state,
      commentCount: counts.get(r.id) ?? 0,
      hasBody: (r.body ?? '').trim().length > 0,
    }))
}

/**
 * Finds the newest commit on the PR whose TurnGate status is "success" and
 * returns the files changed since then. Returns [] when the head itself passed,
 * and null when nothing has passed yet or the diff is incomplete.
 */
export async function changedSinceLastPass(
  api: GitHubApi,
  prNumber: number,
  headSha: string,
  context: string,
): Promise<string[] | null> {
  const shas = await api.listPullCommitShas(prNumber)
  const recent = shas.slice(-MAX_COMMITS_TO_SCAN).reverse()
  if (!recent.includes(headSha)) recent.unshift(headSha)

  for (const sha of recent) {
    const status = await api.getStatus(sha, context)
    if (status?.state === 'success') {
      if (sha === headSha) return []
      return api.compareFiles(sha, headSha)
    }
  }
  return null
}
