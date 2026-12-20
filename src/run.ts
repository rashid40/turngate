import { RUN_COMMAND, RUN_LABEL, STATUS_CONTEXT, type Config } from './config.js'
import { COMMENT_MARKER, finalComment, runningComment, waitingComment } from './comment.js'
import { decide, RUNNING_PHRASE, sameReviewer, type Decision, type Facts, type OpenComment } from './decide.js'
import {
  changedSinceLastPass,
  collectDoneSignals,
  collectReviewerNotes,
  openComments,
  TRUSTED_ASSOCIATIONS,
  unansweredCommands,
  toReviews,
  type GitHubApi,
} from './github.js'
import { summarizeJobStatus } from './report.js'

export interface EventContext {
  eventName: string
  /** PR number from the event payload, if any. */
  prNumber?: number
  /** Commit the run is for when there is no PR (e.g. push). */
  sha: string
  runUrl?: string
  /** Set for issue_comment events whose comment is the run command. */
  command?: RunCommand
}

export interface RunCommand {
  commentId: number
  author: string
  /** The commenter's relation to the repo, e.g. "OWNER", "MEMBER", "COLLABORATOR". */
  association: string
}

export { TRUSTED_ASSOCIATIONS }

export interface Logger {
  info(message: string): void
  warning(message: string): void
}

export interface GateResult {
  run: boolean
  reason: string
  open: OpenComment[]
  /** Commit to check out. For PR comments this is the PR head, not the default branch. */
  sha: string
  /** Commit the turngate status was posted on; the report step must post there too. */
  statusSha: string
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

export interface Gathered {
  facts: Facts
  /** Lost `/turngate run` comments to answer (never on fork PRs). */
  queued: { id: number; author: string }[]
}

export async function gatherFacts(
  api: GitHubApi,
  prNumber: number,
  config: Config,
  log: Logger,
  pull?: Awaited<ReturnType<GitHubApi['getPull']>>,
): Promise<Gathered> {
  pull ??= await api.getPull(prNumber)
  const [rawReviews, threads, recentBots, checkRuns, changed, current, comments] = await Promise.all([
    api.listReviews(prNumber),
    api.listReviewThreads(prNumber),
    config.aiReviewers === 'auto' ? optional(log, 'recent PR reviewers', () => api.listRecentReviewerBots()) : Promise.resolve([]),
    optional(log, 'check runs (add "checks: read")', () => api.listCheckRuns(pull.headSha)),
    changedSinceLastPass(api, prNumber, pull.headSha, STATUS_CONTEXT),
    api.getStatus(pull.headSha, STATUS_CONTEXT),
    optional(log, 'PR comments', () => api.listComments(prNumber)),
  ])
  const reviews = toReviews(rawReviews)
  const queued = pull.fromFork ? [] : unansweredCommands(comments).map((c) => ({ id: c.id, author: c.login }))
  const facts: Facts = {
    isPullRequest: true,
    draft: pull.draft,
    headSha: pull.headSha,
    labels: pull.labels,
    reviews,
    knownBots: [...pull.requestedBots, ...recentBots],
    requestedBots: pull.requestedBots,
    doneSignals: collectDoneSignals(pull.headSha, reviews, checkRuns),
    openComments: openComments(threads),
    reviewerNotes: collectReviewerNotes(checkRuns, comments),
    alreadyRunning: current?.state === 'pending' && current.description.includes(RUNNING_PHRASE),
    alreadyFailed: current?.state === 'failure',
    changedSinceLastPass: changed,
    ...(queued[0] ? { commandBy: queued[0].author } : {}),
  }
  return { facts, queued }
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
  if (ctx.eventName === 'issue_comment') return runCommand(api, ctx, config, log)
  if (ctx.eventName === 'check_run') return runCheck(api, ctx, config, log)

  if (ctx.prNumber === undefined) {
    const reason = `Not a pull request: ${RUNNING_PHRASE}.`
    log.info(reason)
    await attempt(log, `post the "${STATUS_CONTEXT}" status`, () =>
      api.setStatus(ctx.sha, 'pending', STATUS_CONTEXT, reason, ctx.runUrl),
    )
    return { run: true, reason, open: [], sha: ctx.sha, statusSha: ctx.sha }
  }

  return gate(api, ctx, config, log, await gatherFacts(api, ctx.prNumber, config, log), ctx.prNumber, ctx.sha)
}

/**
 * check_run events: another app's check finished, e.g. CodeRabbit, which does
 * not post a GitHub review when it finds nothing. Like comment runs, these use
 * the default branch's workflow, so check out the PR head, and never for forks.
 */
async function runCheck(api: GitHubApi, ctx: EventContext, config: Config, log: Logger): Promise<GateResult> {
  const skip = (reason: string): GateResult => {
    log.info(reason)
    return { run: false, reason, open: [], sha: ctx.sha, statusSha: ctx.sha }
  }
  if (ctx.prNumber === undefined) return skip('This check is not on an open pull request from this repo: nothing to do.')
  const pull = await api.getPull(ctx.prNumber)
  if (pull.fromFork) return skip('Check runs never start full CI for fork PRs.')
  const gathered = await gatherFacts(api, ctx.prNumber, config, log, pull)
  return gate(api, ctx, config, log, gathered, ctx.prNumber, gathered.facts.headSha)
}

/** issue_comment events: only "/turngate run" from someone with write access on a same-repo PR starts full CI. */
async function runCommand(api: GitHubApi, ctx: EventContext, config: Config, log: Logger): Promise<GateResult> {
  const skip = (reason: string): GateResult => {
    log.info(reason)
    return { run: false, reason, open: [], sha: ctx.sha, statusSha: ctx.sha }
  }
  if (ctx.prNumber === undefined || ctx.command === undefined) return skip(`Not a ${RUN_COMMAND} comment on a PR: nothing to do.`)

  const { command, prNumber } = ctx
  const pull = await api.getPull(prNumber)
  const refused = !TRUSTED_ASSOCIATIONS.has(command.association)
    ? `@${command.author} needs write access to use ${RUN_COMMAND}.`
    : pull.fromFork
      ? `${RUN_COMMAND} does not run fork PRs, because a comment run would test their code with a write token.`
      : undefined
  if (refused) {
    await attempt(log, 'react to the comment', () => api.reactToComment(command.commentId, 'confused'))
    return skip(refused)
  }

  await attempt(log, 'react to the comment', () => api.reactToComment(command.commentId, 'rocket'))
  const gathered = await gatherFacts(api, prNumber, config, log, pull)
  const facts = { ...gathered.facts, commandBy: command.author }
  // Comment runs start on the default branch, so tell checkout to use the PR head.
  return gate(api, ctx, config, log, { facts, queued: gathered.queued }, prNumber, facts.headSha)
}

async function gate(
  api: GitHubApi,
  ctx: EventContext,
  config: Config,
  log: Logger,
  { facts, queued }: Gathered,
  prNumber: number,
  sha: string,
): Promise<GateResult> {
  const decision: Decision = decide(facts, config)
  log.info(`PR #${prNumber} @ ${facts.headSha.slice(0, 7)}: ${decision.reason}`)

  // Mark lost commands as handled, so each one starts full CI at most once.
  for (const c of queued) await attempt(log, 'react to the comment', () => api.reactToComment(c.id, 'rocket'))

  const statusSha = facts.headSha
  if (decision.state === 'none') return { run: false, reason: decision.reason, open: [], sha, statusSha }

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

  return { run: decision.run, reason: decision.reason, open: decision.open, sha, statusSha }
}

/**
 * Posts the final status. `statusSha` is the commit the gate step judged; a new
 * push may have moved the PR head since (that is how a run gets cancelled), and
 * the result belongs to the commit that ran, not the new one.
 */
export async function runReport(
  api: GitHubApi,
  ctx: EventContext,
  config: Config,
  log: Logger,
  gateRan: boolean,
  statusSha?: string,
): Promise<void> {
  if (!gateRan) {
    log.info('TurnGate did not start full CI in this job, so its status stands.')
    return
  }
  const outcome = summarizeJobStatus(config.jobStatus ?? '')
  const head = ctx.prNumber === undefined ? ctx.sha : (await api.getPull(ctx.prNumber)).headSha
  const sha = statusSha ?? head
  log.info(`${outcome.state} on ${sha.slice(0, 7)}: ${outcome.description}`)

  let commentUrl: string | undefined
  // The PR comment describes the latest commit, so leave it alone once a newer one exists.
  if (ctx.prNumber !== undefined && sha === head) {
    const prNumber = ctx.prNumber
    await attempt(log, 'update the TurnGate PR comment', async () => {
      commentUrl = await upsertComment(api, prNumber, finalComment(sha, outcome.final), false)
    })
  }
  await attempt(log, `post the "${STATUS_CONTEXT}" status`, () =>
    api.setStatus(sha, outcome.state, STATUS_CONTEXT, outcome.description, commentUrl ?? ctx.runUrl),
  )
}
