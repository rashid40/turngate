import { normalizeLogin, type Config } from './config.js'
import { matchesAny } from './glob.js'

export interface Review {
  /** Normalized login (see normalizeLogin). */
  reviewer: string
  isBot: boolean
  /** Commit the review was made on. */
  commitId: string
  state: string
  /** Inline comments attached to this review. */
  commentCount: number
  /** True if the review has a non-empty summary body. */
  hasBody: boolean
}

export interface Facts {
  /** github.event_name */
  event: string
  /** payload.action, e.g. "synchronize", "ready_for_review", "submitted". */
  action?: string
  /** False for push events and other runs not tied to a pull request. */
  isPullRequest: boolean
  draft: boolean
  headSha: string
  /** When the head commit was pushed (committer date). */
  lastPushAt: Date
  now: Date
  reviews: Review[]
  labels: string[]
  /**
   * Files changed since the most recent commit on this PR that passed full CI.
   * `null` when no commit has passed yet, or the change list could not be
   * worked out (in which case TurnGate plays safe and treats code as changed).
   */
  changedSinceLastPass: string[] | null
}

export type DecisionState = 'pending' | 'success'

export interface Decision {
  /** Whether the expensive jobs should run now. */
  run: boolean
  /** Status to post when not running. When running, the status is pending until report. */
  state: DecisionState
  reason: string
}

export const RUN_LABEL = 'turngate:run'

/** GitHub uses different logins for Copilot in settings and in review payloads. */
const ALIASES: Record<string, string[]> = {
  'copilot-pull-request-reviewer': ['copilot'],
  copilot: ['copilot-pull-request-reviewer'],
}

function sameReviewer(configured: string, actual: string): boolean {
  if (configured === actual) return true
  return (ALIASES[configured] ?? []).includes(actual)
}

function minutes(ms: number): string {
  const m = Math.floor(ms / 60_000)
  return m === 1 ? '1 min' : `${m} min`
}

export function expectedReviewers(config: Config, reviews: readonly Review[]): string[] {
  if (config.aiReviewers !== 'auto') return config.aiReviewers
  return [...new Set(reviews.filter((r) => r.isBot).map((r) => r.reviewer))].sort()
}

/**
 * The core rule. Pure: no I/O, so every branch is unit tested.
 *
 * Order matters: explicit triggers first, then the "already passed" shortcut,
 * then the round logic.
 */
export function decide(facts: Facts, config: Config): Decision {
  // 1. Not a PR (e.g. push to main): always run full CI.
  if (!facts.isPullRequest) {
    return { run: true, state: 'pending', reason: 'Not a pull request: running full CI.' }
  }

  // 2. Explicit requests from a person.
  if (facts.event === 'workflow_dispatch') {
    return { run: true, state: 'pending', reason: 'Started manually: running full CI.' }
  }
  if (facts.labels.includes(RUN_LABEL)) {
    return { run: true, state: 'pending', reason: `Label "${RUN_LABEL}" is set: running full CI.` }
  }

  // 3. Drafts wait until they are marked ready.
  if (facts.draft) {
    return { run: false, state: 'pending', reason: 'Draft PR: full CI runs when it is marked ready for review.' }
  }

  // 4. Nothing worth testing changed since the last passing commit.
  if (facts.changedSinceLastPass !== null) {
    const relevant = facts.changedSinceLastPass.filter((f) => !matchesAny(f, config.ignorePaths))
    if (relevant.length === 0) {
      return {
        run: false,
        state: 'success',
        reason:
          facts.changedSinceLastPass.length === 0
            ? 'This commit already passed full CI.'
            : 'Same code already passed: only ignored files changed.',
      }
    }
  }

  // 5. Marking the PR ready is an explicit "it's CI's turn".
  if (facts.event === 'pull_request' && facts.action === 'ready_for_review') {
    return { run: true, state: 'pending', reason: 'Marked ready for review: running full CI.' }
  }

  const quietMs = Math.max(0, facts.now.getTime() - facts.lastPushAt.getTime())
  const quietEnough = quietMs >= config.quietMinutes * 60_000

  // 6. Safety limit so a stuck reviewer never blocks CI forever.
  if (quietMs >= config.maxWaitMinutes * 60_000) {
    return {
      run: true,
      state: 'pending',
      reason: `No pushes for ${minutes(quietMs)} (max wait reached): running full CI.`,
    }
  }

  // 7. Round logic.
  const expected = expectedReviewers(config, facts.reviews)
  if (expected.length > 0) {
    const onHead = facts.reviews.filter((r) => r.commitId === facts.headSha)
    const missing = expected.filter((e) => !onHead.some((r) => sameReviewer(e, r.reviewer)))
    if (missing.length > 0) {
      return {
        run: false,
        state: 'pending',
        reason: `Waiting for ${missing.join(', ')} to review the latest commit.`,
      }
    }

    const expectedOnHead = onHead.filter((r) => expected.some((e) => sameReviewer(e, r.reviewer)))
    const clean = expectedOnHead.every(
      (r) => r.commentCount === 0 && r.state !== 'CHANGES_REQUESTED' && (r.state === 'APPROVED' || !r.hasBody),
    )
    if (clean) {
      return {
        run: true,
        state: 'pending',
        reason: 'Review round finished with no new comments: running full CI.',
      }
    }
    if (quietEnough) {
      return {
        run: true,
        state: 'pending',
        reason: `Reviewers done and no pushes for ${minutes(quietMs)}: running full CI.`,
      }
    }
    return {
      run: false,
      state: 'pending',
      reason: `Reviewers left comments. Waiting for fixes, or ${config.quietMinutes} min with no pushes.`,
    }
  }

  // 8. No AI reviewers involved: plain quiet period.
  if (quietEnough) {
    return { run: true, state: 'pending', reason: `No pushes for ${minutes(quietMs)}: running full CI.` }
  }
  return {
    run: false,
    state: 'pending',
    reason: `Waiting for ${config.quietMinutes} min with no pushes (last push ${minutes(quietMs)} ago).`,
  }
}

export { normalizeLogin }
