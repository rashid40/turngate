import { STATUS_CONTEXT, RUN_LABEL, type Config } from './config.js'
import { COMMENT_MARKER, finalComment, runningComment, waitingComment } from './comment.js'
import { decide, RUNNING_PHRASE, sameReviewer, type Decision, type Facts, type OpenComment } from './decide.js'
import { changedSinceLastPass, collectDoneSignals, openComments, toReviews, type GitHubApi } from './github.js'
import { summarizeJobStatus } from './report.js'

export interface EventContext {
  eventName: string
  /** PR number from the event payload, if any. */
  prNumber?: number
  /** Commit the run is for when there is no PR (e.g. push). */
  sha: string
  runUrl?: string
}

export interface Logger {
  info(message: string): void
  warning(message: string): void
}

export interface GateResult {
  run: boolean
  reason: string
  open: OpenComment[]
}

async function attempt(log: Logger, what: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn()
  } catch (err) {
    // Typical cause: a PR from a fork, where the token is read-only.
    log.warning(`Could not ${what}: ${(err as Error).message}`)
  }
}

async function optional<T>(log: Logger, what: string, fn: () => Promise<T[]>): Promise<T[]> {
  try {
    return await fn()
  } catch (err) {
    log.warning(`Could not read ${what} (${(err as Error).message}); continuing without it.`)
    return []
  }
}

export async function gatherFacts(api: GitHubApi, prNumber: number, config: Config, log: Logger): Promise<Facts> {
  const pull = await api.getPull(prNumber)
  const [rawReviews, threads, recentBots, checkRuns, changed, current] = await Promise.all([
    api.listReviews(prNumber),
    api.listReviewThreads(prNumber),
    config.aiReviewers === 'auto' ? optional(log, 'recent PR reviewers', () => api.listRecentReviewerBots()) : Promise.resolve([]),
    optional(log, 'check runs (add "checks: read")', () => api.listCheckRuns(pull.headSha)),
    changedSinceLastPass(api, prNumber, pull.headSha, STATUS_CONTEXT),
    api.getStatus(pull.headSha, STATUS_CONTEXT),
  ])
  const reviews = toReviews(rawReviews)
  return {
    isPullRequest: true,
    draft: pull.draft,
    headSha: pull.headSha,
    labels: pull.labels,
    reviews,
    knownBots: [...pull.requestedBots, ...recentBots],
    requestedBots: pull.requestedBots,
    doneSignals: collectDoneSignals(pull.headSha, reviews, checkRuns),
    openComments: openComments(threads),
    alreadyRunning: current?.state === 'pending' && current.description.includes(RUNNING_PHRASE),
    changedSinceLastPass: changed,
  }
}

/** Creates or edits TurnGate's single PR comment. Never creates one just to say "running". */
async function upsertComment(api: GitHubApi, prNumber: number, body: string, createIfMissing: boolean): Promise<string | undefined> {
  const existing = await api.findComment(prNumber, COMMENT_MARKER)
  if (existing) {
    if (existing.body !== body) await api.updateComment(existing.id, body)
    return existing.url
  }
  if (!createIfMissing) return undefined
  return (await api.createComment(prNumber, body)).url
}

export async function runGate(api: GitHubApi, ctx: EventContext, config: Config, log: Logger): Promise<GateResult> {
  if (ctx.prNumber === undefined) {
    const reason = `Not a pull request: ${RUNNING_PHRASE}.`
    log.info(reason)
    await attempt(log, `post the "${STATUS_CONTEXT}" status`, () =>
      api.setStatus(ctx.sha, 'pending', STATUS_CONTEXT, reason, ctx.runUrl),
    )
    return { run: true, reason, open: [] }
  }

  const prNumber = ctx.prNumber
  const facts = await gatherFacts(api, prNumber, config, log)
  const decision: Decision = decide(facts, config)
  log.info(`PR #${prNumber} @ ${facts.headSha.slice(0, 7)}: ${decision.reason}`)

  if (decision.state === 'none') return { run: false, reason: decision.reason, open: [] }

  let commentUrl: string | undefined
  await attempt(log, 'update the TurnGate PR comment', async () => {
    const body = decision.run
      ? runningComment(facts.headSha, decision.reason)
      : decision.state === 'success'
        ? finalComment(facts.headSha, 'success')
        : waitingComment(decision, facts.headSha)
    // Only a hold is worth a new comment. Other states just update an existing one.
    commentUrl = await upsertComment(api, prNumber, body, !decision.run && decision.state === 'pending')
  })

  const description = decision.run || decision.state === 'success' ? decision.reason : `${decision.reason} See the TurnGate comment.`
  await attempt(log, `post the "${STATUS_CONTEXT}" status`, () =>
    api.setStatus(facts.headSha, decision.state as 'pending' | 'success', STATUS_CONTEXT, description, commentUrl ?? ctx.runUrl),
  )

  if (decision.run && facts.labels.includes(RUN_LABEL)) {
    // The label is a one-time button: take it off so later pushes follow the normal rule.
    await attempt(log, `remove the "${RUN_LABEL}" label`, () => api.removeLabel(prNumber, RUN_LABEL))
  }

  // Copilot only re-reviews new pushes when "Review new pushes" is on. If every
  // comment is dealt with and Copilot is the one missing, ask it once.
  const copilotMissing = decision.waitingFor.some((w) => sameReviewer('copilot', w))
  const copilotRequested = facts.requestedBots.some((b) => sameReviewer('copilot', b))
  if (!decision.run && decision.open.length === 0 && copilotMissing && !copilotRequested) {
    await attempt(log, 'request a Copilot review', () => api.requestCopilotReview(prNumber))
  }

  return { run: decision.run, reason: decision.reason, open: decision.open }
}

export async function runReport(api: GitHubApi, ctx: EventContext, config: Config, log: Logger, gateRan: boolean): Promise<void> {
  if (!gateRan) {
    log.info('TurnGate did not start full CI in this job, so its status stands.')
    return
  }
  const outcome = summarizeJobStatus(config.jobStatus ?? '')
  const sha = ctx.prNumber === undefined ? ctx.sha : (await api.getPull(ctx.prNumber)).headSha
  log.info(`${outcome.state}: ${outcome.description}`)

  let commentUrl: string | undefined
  if (ctx.prNumber !== undefined) {
    const prNumber = ctx.prNumber
    await attempt(log, 'update the TurnGate PR comment', async () => {
      commentUrl = await upsertComment(api, prNumber, finalComment(sha, outcome.final), false)
    })
  }
  await attempt(log, `post the "${STATUS_CONTEXT}" status`, () =>
    api.setStatus(sha, outcome.state, STATUS_CONTEXT, outcome.description, commentUrl ?? ctx.runUrl),
  )
}
