import { normalizeLogin, RUN_COMMAND, RUN_LABEL, type Config } from './config.js'
import { matchesAny } from './glob.js'

export interface Review {
  /** Normalized login (see normalizeLogin). */
  reviewer: string
  isBot: boolean
  /** Commit the review was made on. */
  commitId: string
  state: string
  /** Link to the review, when it has summary text (it may hold notes that are not threads). */
  summaryUrl?: string
}

/** Why a reviewer may not review the latest commit on its own. */
export interface ReviewerNote {
  reviewer: string
  note: string
}

/** Link to an AI reviewer's latest review summary. */
export interface ReviewSummary {
  reviewer: string
  url: string
}

/** An AI review comment whose conversation is still open. */
export interface OpenComment {
  author: string
  path: string
  line: number | null
  url: string
  /** First line of the comment, shortened. */
  summary: string
}

export interface Facts {
  /** False for push events and other runs not tied to a pull request. */
  isPullRequest: boolean
  draft: boolean
  headSha: string
  labels: string[]
  /** Who asked for full CI with the run command in this event, if anyone. */
  commandBy?: string
  /** Reviews on this PR. */
  reviews: Review[]
  /** Bots seen as reviewers elsewhere: requested on this PR, or reviewing recent merged PRs. */
  knownBots: string[]
  /** Bots with a review request pending on this PR right now. */
  requestedBots: string[]
  /** Who signalled "done" on the head commit: reviewers of it and apps whose check on it finished. */
  doneSignals: string[]
  /** Review conversations that are not resolved and whose code has not changed. */
  openComments: OpenComment[]
  /** Reviewers whose check was skipped on the head commit, or who said they are out of quota. */
  reviewerNotes: ReviewerNote[]
  /** True when TurnGate already started full CI for this exact commit. */
  alreadyRunning: boolean
  /** True when full CI already failed on this exact commit. */
  alreadyFailed?: boolean
  /**
   * Files changed since the most recent commit on this PR that passed full CI.
   * `null` when no commit has passed yet, or the change list could not be
   * worked out (in which case TurnGate plays safe and treats code as changed).
   */
  changedSinceLastPass: string[] | null
}

export interface Decision {
  /** Whether the expensive steps should run now. */
  run: boolean
  /** Status to post. "none" leaves the current status alone. */
  state: 'pending' | 'success' | 'none'
  reason: string
  /** Reviewers that have not reviewed the latest commit yet. */
  waitingFor: string[]
  /** AI comments still open. */
  open: OpenComment[]
  /** Notes on reviewers in waitingFor that may never review by themselves. */
  notes: ReviewerNote[]
  /** Latest review summary of each AI reviewer, for notes outside the diff. */
  summaries: ReviewSummary[]
}

/** Every reason that starts a run contains this phrase. */
export const RUNNING_PHRASE = 'running full CI'

/** GitHub uses different logins for Copilot in different places. */
const ALIASES: Record<string, string[]> = {
  'copilot-pull-request-reviewer': ['copilot'],
  copilot: ['copilot-pull-request-reviewer'],
}

/** Lowercase, strip "[bot]", drop spaces: "CodeRabbit" -> "coderabbit". */
export function normalizeSignal(name: string): string {
  return normalizeLogin(name).replace(/\s+/g, '')
}

/**
 * Loose match between a reviewer and a signal, so that "coderabbitai" matches
 * the "CodeRabbit" check and "copilot" matches "copilot-pull-request-reviewer".
 */
export function sameReviewer(configured: string, actual: string): boolean {
  const a = normalizeSignal(configured)
  const b = normalizeSignal(actual)
  if (a === b) return true
  if ((ALIASES[a] ?? []).includes(b)) return true
  return Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a))
}

/** Bots that post reviews but are not AI reviewers worth waiting for. */
const NOT_AI_REVIEWERS = ['github-actions', 'dependabot']

/** Reviewers to wait for: the configured list, or every bot seen reviewing. */
export function expectedReviewers(config: Config, facts: Pick<Facts, 'reviews' | 'knownBots'>): string[] {
  if (config.aiReviewers !== 'auto') return config.aiReviewers
  const found: string[] = []
  for (const name of [...facts.reviews.filter((r) => r.isBot).map((r) => r.reviewer), ...facts.knownBots]) {
    if (NOT_AI_REVIEWERS.includes(normalizeSignal(name))) continue
    if (!found.some((f) => sameReviewer(f, name))) found.push(normalizeSignal(name))
  }
  return found.sort()
}

/** The newest review with summary text from each expected reviewer. */
function latestSummaries(reviews: readonly Review[], expected: readonly string[]): ReviewSummary[] {
  const out: ReviewSummary[] = []
  for (const e of expected) {
    const r = reviews.filter((x) => x.summaryUrl !== undefined && sameReviewer(e, x.reviewer)).at(-1)
    if (r) out.push({ reviewer: e, url: r.summaryUrl as string })
  }
  return out
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

function result(run: boolean, state: Decision['state'], reason: string, extra: Partial<Decision> = {}): Decision {
  return { run, state, reason, waitingFor: [], open: [], notes: [], summaries: [], ...extra }
}

/**
 * The core rule. Pure: no I/O, so every branch is unit tested.
 *
 * A review round is over when every AI reviewer has reviewed the latest
 * commit and none of their comments is still open. A comment stops being
 * open when the code under it changes (fixed) or its conversation is
 * resolved (skipped on purpose).
 */
export function decide(facts: Facts, config: Config): Decision {
  if (!facts.isPullRequest) {
    return result(true, 'pending', `Not a pull request: ${RUNNING_PHRASE}.`)
  }

  if (facts.commandBy !== undefined) {
    return result(true, 'pending', `${RUN_COMMAND} by @${facts.commandBy}: ${RUNNING_PHRASE}.`)
  }

  if (facts.labels.includes(RUN_LABEL)) {
    return result(true, 'pending', `Label "${RUN_LABEL}" added: ${RUNNING_PHRASE}.`)
  }

  if (facts.alreadyRunning) {
    return result(false, 'none', 'Full CI is already running for this commit.')
  }

  if (facts.alreadyFailed) {
    // Running the same code again would fail again. Keep the red status until a fix is pushed.
    return result(false, 'none', `Full CI already failed on this commit: push a fix, or comment ${RUN_COMMAND} to run it again.`)
  }

  if (facts.draft) {
    return result(false, 'pending', 'Draft PR: full CI runs once it is marked ready for review.')
  }

  if (facts.changedSinceLastPass !== null) {
    const relevant = facts.changedSinceLastPass.filter((f) => !matchesAny(f, config.ignorePaths))
    if (relevant.length === 0) {
      return result(
        false,
        'success',
        facts.changedSinceLastPass.length === 0
          ? 'This commit already passed full CI.'
          : 'Same code already passed full CI: only ignored files changed.',
      )
    }
  }

  const expected = expectedReviewers(config, facts)
  if (expected.length === 0) {
    return result(true, 'pending', `No AI reviewers to wait for: ${RUNNING_PHRASE}.`)
  }

  const open = facts.openComments.filter((c) => expected.some((e) => sameReviewer(e, c.author)))
  const waitingFor = expected.filter((e) => !facts.doneSignals.some((d) => sameReviewer(e, d)))

  if (open.length > 0 || waitingFor.length > 0) {
    const notes = facts.reviewerNotes.filter((n) => waitingFor.some((w) => sameReviewer(w, n.reviewer)))
    const parts: string[] = []
    if (open.length > 0) parts.push(`${plural(open.length, 'AI comment')} open`)
    if (waitingFor.length > 0) parts.push(`waiting for ${waitingFor.join(', ')} to review the latest commit`)
    const text = parts.join(', ')
    const stuck = notes.length > 0 ? ` ${notes.map((n) => n.reviewer).join(', ')} may not review it by itself.` : ''
    return result(false, 'pending', `${text.charAt(0).toUpperCase()}${text.slice(1)}.${stuck}`, {
      waitingFor,
      open,
      notes,
      summaries: latestSummaries(facts.reviews, expected),
    })
  }

  return result(true, 'pending', `Review round finished, no AI comments open: ${RUNNING_PHRASE}.`)
}
