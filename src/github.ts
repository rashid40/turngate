import { isRunCommand, normalizeLogin } from './config.js'
import { normalizeSignal, sameReviewer, type OpenComment, type Review, type ReviewerNote } from './decide.js'

/**
 * The small slice of the GitHub API that TurnGate uses.
 * Kept as an interface so the logic can be tested with a fake.
 */
export interface GitHubApi {
  getPull(n: number): Promise<PullInfo>
  listReviews(n: number): Promise<RawReview[]>
  /** Review conversations on the PR, with their resolved and outdated state. */
  listReviewThreads(n: number): Promise<RawThread[]>
  /** Logins of bots that reviewed the repo's most recently merged PRs. */
  listRecentReviewerBots(): Promise<string[]>
  /** Check runs on a commit. */
  listCheckRuns(sha: string): Promise<RawCheckRun[]>
  /** PR commit SHAs, oldest first. */
  listPullCommitShas(n: number): Promise<string[]>
  /** Latest state and description of a status context on a commit, or undefined. */
  getStatus(sha: string, context: string): Promise<StatusInfo | undefined>
  /** Files changed between two commits, or null if the list is incomplete. */
  compareFiles(base: string, head: string): Promise<string[] | null>
  setStatus(sha: string, state: 'pending' | 'success' | 'failure', context: string, description: string, targetUrl?: string): Promise<void>
  /** The PR comment whose body contains the marker, if any. */
  findComment(n: number, marker: string): Promise<PrComment | undefined>
  createComment(n: number, body: string): Promise<PrComment>
  updateComment(id: number, body: string): Promise<void>
  removeLabel(n: number, label: string): Promise<void>
  /** Adds a reaction to a PR conversation comment. */
  reactToComment(commentId: number, content: 'rocket' | 'confused'): Promise<void>
  requestCopilotReview(n: number): Promise<void>
  /** PR conversation comments, oldest first. */
  listComments(n: number): Promise<IssueComment[]>
}

export interface IssueComment {
  id: number
  login: string
  userType: string
  body: string
  /** The author's relation to the repo, e.g. "OWNER". */
  association: string
  /** How many 🚀 and 😕 reactions it has: TurnGate's way of marking a command as handled. */
  handled: number
}

export interface PullInfo {
  number: number
  draft: boolean
  headSha: string
  labels: string[]
  /** True when the PR comes from a fork. */
  fromFork: boolean
  /** Logins of bots currently requested as reviewers, e.g. "Copilot". */
  requestedBots: string[]
}

export interface RawReview {
  login: string
  userType: string
  commitId: string | null
  state: string
  /** Review summary text; may be empty. */
  body: string
  url: string
}

export interface RawThread {
  isResolved: boolean
  isOutdated: boolean
  path: string
  line: number | null
  /** The first comment of the conversation. */
  author: string
  body: string
  url: string
}

export interface RawCheckRun {
  name: string
  appSlug: string
  status: string
  /** "success", "skipped", ... once completed, else null. */
  conclusion: string | null
  /** Short text the check shows, e.g. "Review skipped: manual review required". */
  title: string | null
}

/** Check conclusions that mean the reviewer did not actually review. */
const NOT_REVIEWED = new Set(['skipped', 'cancelled', 'stale'])

export interface StatusInfo {
  state: string
  description: string
}

export interface PrComment {
  id: number
  body: string
  url: string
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
      ...(r.body.trim() !== '' && r.url !== '' ? { summaryUrl: r.url } : {}),
    }))
}

/** Everyone who signalled "done" on the head commit, normalized and de-duplicated. */
export function collectDoneSignals(headSha: string, reviews: readonly Review[], checkRuns: readonly RawCheckRun[]): string[] {
  const out = new Set<string>()
  for (const r of reviews) if (r.commitId === headSha) out.add(r.reviewer)
  for (const c of checkRuns) {
    // A skipped check (e.g. CodeRabbit not reviewing this repo) is not a finished review.
    if (c.status !== 'completed' || NOT_REVIEWED.has(c.conclusion ?? '')) continue
    out.add(normalizeSignal(c.appSlug))
    out.add(normalizeSignal(c.name))
  }
  out.delete('')
  return [...out].sort()
}

/** Only people with write access can start full CI from a comment. */
export const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR'])

/**
 * `/turngate run` comments from trusted people that TurnGate never answered.
 * GitHub keeps only one queued run per concurrency group and drops the older
 * one, so a command can be lost; the next run picks it up from here.
 */
export function unansweredCommands(comments: readonly IssueComment[]): IssueComment[] {
  return comments.filter((c) => c.handled === 0 && TRUSTED_ASSOCIATIONS.has(c.association) && isRunCommand(c.body))
}

/** Phrases reviewers post when they are out of quota. */
const LIMIT_PHRASES = ['review limit reached', 'rate limit exceeded']

/**
 * Why a reviewer may never review the head commit on its own: its check on
 * the head was skipped or cancelled, or it posted that it is out of quota.
 */
export function collectReviewerNotes(checkRuns: readonly RawCheckRun[], comments: readonly IssueComment[]): ReviewerNote[] {
  const notes: ReviewerNote[] = []
  const add = (reviewer: string, note: string) => {
    if (reviewer !== '' && !notes.some((n) => sameReviewer(n.reviewer, reviewer))) notes.push({ reviewer, note })
  }
  for (const c of checkRuns) {
    if (c.status === 'completed' && NOT_REVIEWED.has(c.conclusion ?? '')) {
      add(normalizeSignal(c.appSlug || c.name), c.title?.trim() || `Its check on this commit was ${c.conclusion}.`)
    }
  }
  // The newest comment from each bot decides: a later normal comment means the limit has passed.
  const latest = new Map<string, IssueComment>()
  for (const c of comments) if (c.userType === 'Bot') latest.set(normalizeLogin(c.login), c)
  for (const [login, c] of latest) {
    const text = cutBlocks(c.body, '<!--', '-->').toLowerCase()
    if (LIMIT_PHRASES.some((p) => text.includes(p))) add(login, 'It says it has hit its review limit for now.')
  }
  return notes
}

/** Removes every `open ... close` block; an unclosed block runs to the end. */
function cutBlocks(text: string, open: string, close: string): string {
  let out = text
  for (let i = out.indexOf(open); i !== -1; i = out.indexOf(open)) {
    const j = out.indexOf(close, i + open.length)
    out = out.slice(0, i) + (j === -1 ? '' : out.slice(j + close.length))
  }
  return out
}

/** Drops HTML comments, collapsed sections and tags, leaving no "<" or ">" behind. */
export function stripHtml(text: string): string {
  const visible = cutBlocks(cutBlocks(text, '<!--', '-->'), '<details', '</details>')
  let out = ''
  let inTag = false
  for (const ch of visible) {
    if (ch === '<') inTag = true
    else if (ch === '>') inTag = false
    else if (!inTag) out += ch
  }
  return out
}

/** Shortest useful one-line summary of a review comment. */
export function summarize(body: string, max = 100): string {
  const text = stripHtml(body)
  const line =
    text
      .split('\n')
      // Skip italic tag lines such as CodeRabbit's "_⚠️ Potential issue_".
      .filter((l) => !/^\s*_[^_]+_\s*$/.test(l))
      // ...and severity tag lines such as "Minor · Data Integrity · Quick win".
      .filter((l) => !l.includes(' · '))
      .map((l) => l.replace(/^[\s>#*_`-]+|[\s*_`]+$/g, '').trim())
      .find((l) => l.length > 0) ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** Text reviewers add to a comment once a later commit fixed it, e.g. CodeRabbit's "✅ Addressed in commit abc1234". */
const ADDRESSED = /addressed in commits?\s+[0-9a-f]{7,40}/i

/** True when the reviewer itself marked the comment as fixed. */
export function isAddressed(body: string): boolean {
  // Only hidden comments are cut: comment text often holds a bare "<", as in "i < items.length".
  return ADDRESSED.test(cutBlocks(body, '<!--', '-->'))
}

/**
 * Conversations that still need attention: not resolved, the code under them
 * has not changed, and the reviewer has not marked them as addressed.
 */
export function openComments(threads: readonly RawThread[]): OpenComment[] {
  return threads
    .filter((t) => !t.isResolved && !t.isOutdated && !isAddressed(t.body))
    .map((t) => ({
      author: normalizeLogin(t.author),
      path: t.path,
      line: t.line,
      url: t.url,
      summary: summarize(t.body),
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
