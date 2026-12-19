import { normalizeLogin } from './config.js'
import { normalizeSignal, type Review } from './decide.js'

/**
 * The small slice of the GitHub REST API that TurnGate uses.
 * Kept as an interface so the logic can be tested with a fake.
 */
export interface GitHubApi {
  getPull(n: number): Promise<PullInfo>
  listReviews(n: number): Promise<RawReview[]>
  /** Inline review comments on the PR. */
  listReviewComments(n: number): Promise<RawReviewComment[]>
  /** Conversation comments on the PR. */
  listIssueComments(n: number): Promise<RawIssueComment[]>
  /** Check runs on a commit. */
  listCheckRuns(sha: string): Promise<RawCheckRun[]>
  /** Latest status per context on a commit. */
  listStatuses(sha: string): Promise<RawStatus[]>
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

export interface RawReviewComment {
  login: string
  commitId: string | null
}

export interface RawIssueComment {
  login: string
  userType: string
  createdAt: Date
}

export interface RawCheckRun {
  name: string
  appSlug: string
  status: string
}

export interface RawStatus {
  context: string
  state: string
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
  headRef: string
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

export function toReviews(raw: readonly RawReview[]): Review[] {
  return raw
    .filter((r) => r.commitId !== null && r.state !== 'PENDING' && r.state !== 'DISMISSED')
    .map((r) => ({
      reviewer: normalizeLogin(r.login),
      isBot: r.userType === 'Bot',
      commitId: r.commitId as string,
      state: r.state,
    }))
}

export interface SignalSources {
  headSha: string
  lastPushAt: Date
  ownContext: string
  reviews: readonly Review[]
  checkRuns: readonly RawCheckRun[]
  statuses: readonly RawStatus[]
  issueComments: readonly RawIssueComment[]
}

/** Everyone who signalled "done" on the head commit, normalized and de-duplicated. */
export function collectDoneSignals(src: SignalSources): string[] {
  const out = new Set<string>()
  for (const r of src.reviews) if (r.commitId === src.headSha) out.add(r.reviewer)
  for (const c of src.checkRuns) {
    if (c.status !== 'completed') continue
    out.add(normalizeSignal(c.appSlug))
    out.add(normalizeSignal(c.name))
  }
  for (const st of src.statuses) {
    if (st.state === 'pending' || st.context === src.ownContext) continue
    out.add(normalizeSignal(st.context))
  }
  for (const c of src.issueComments) {
    if (c.userType === 'Bot' && c.createdAt.getTime() >= src.lastPushAt.getTime()) out.add(normalizeSignal(c.login))
  }
  out.delete('')
  return [...out].sort()
}

export function inlineCommentAuthorsOnHead(comments: readonly RawReviewComment[], headSha: string): string[] {
  return comments.filter((c) => c.commitId === headSha).map((c) => normalizeSignal(c.login))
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
