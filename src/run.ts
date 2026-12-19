import type { Config } from './config.js'
import { decide, expectedReviewers, type Decision, type Facts } from './decide.js'
import { changedSinceLastPass, toReviews, type GitHubApi } from './github.js'
import { summarizeResults } from './report.js'

export interface EventContext {
  eventName: string
  action?: string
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
}

const COPILOT_REVIEWER = 'copilot-pull-request-reviewer[bot]'

async function safeSetStatus(
  api: GitHubApi,
  log: Logger,
  ...args: Parameters<GitHubApi['setStatus']>
): Promise<void> {
  try {
    await api.setStatus(...args)
  } catch (err) {
    // Typical cause: PR from a fork, where the token is read-only.
    log.warning(`Could not post the "${args[2]}" status: ${(err as Error).message}`)
  }
}

export async function gatherFacts(api: GitHubApi, ctx: EventContext, prNumber: number, config: Config, now: Date): Promise<Facts> {
  const pull = await api.getPull(prNumber)
  const [rawReviews, commentIds, lastPushAt, changed] = await Promise.all([
    api.listReviews(prNumber),
    api.listReviewCommentReviewIds(prNumber),
    api.getCommitDate(pull.headSha),
    changedSinceLastPass(api, prNumber, pull.headSha, config.statusContext),
  ])
  return {
    event: ctx.eventName,
    action: ctx.action,
    isPullRequest: true,
    draft: pull.draft,
    headSha: pull.headSha,
    lastPushAt,
    now,
    reviews: toReviews(rawReviews, commentIds),
    labels: pull.labels,
    changedSinceLastPass: changed,
  }
}

export async function runGate(api: GitHubApi, ctx: EventContext, config: Config, log: Logger, now = new Date()): Promise<GateResult> {
  const prNumber = config.prNumber ?? ctx.prNumber

  if (prNumber === undefined) {
    const decision: Decision = decide(
      {
        event: ctx.eventName,
        action: ctx.action,
        isPullRequest: false,
        draft: false,
        headSha: ctx.sha,
        lastPushAt: now,
        now,
        reviews: [],
        labels: [],
        changedSinceLastPass: null,
      },
      config,
    )
    log.info(decision.reason)
    await safeSetStatus(api, log, ctx.sha, 'pending', config.statusContext, decision.reason, ctx.runUrl)
    return { run: decision.run, reason: decision.reason }
  }

  const facts = await gatherFacts(api, ctx, prNumber, config, now)
  const decision = decide(facts, config)
  log.info(`PR #${prNumber} @ ${facts.headSha.slice(0, 7)}: ${decision.reason}`)

  await safeSetStatus(api, log, facts.headSha, decision.state, config.statusContext, decision.reason, ctx.runUrl)

  if (decision.run && config.requestAiRereview) {
    const copilotDone = facts.reviews.some(
      (r) => (r.reviewer === 'copilot' || r.reviewer === 'copilot-pull-request-reviewer') && r.commitId === facts.headSha,
    )
    const wanted = expectedReviewers(config, facts.reviews)
    const copilotWanted = config.aiReviewers === 'auto' || wanted.some((w) => w.startsWith('copilot'))
    if (!copilotDone && copilotWanted) {
      try {
        await api.requestReviewers(prNumber, [COPILOT_REVIEWER])
        log.info('Requested one Copilot re-review for this round.')
      } catch (err) {
        log.warning(`Could not request a Copilot re-review: ${(err as Error).message}`)
      }
    }
  }

  return { run: decision.run, reason: decision.reason }
}

export async function runReport(api: GitHubApi, ctx: EventContext, config: Config, log: Logger): Promise<void> {
  if (!config.results) {
    throw new Error('Report mode needs the "results" input: results: ${{ toJSON(needs) }}')
  }
  const outcome = summarizeResults(config.results)
  if (!outcome.post) {
    log.info(outcome.reason)
    return
  }

  const prNumber = config.prNumber ?? ctx.prNumber
  const sha = prNumber === undefined ? ctx.sha : (await api.getPull(prNumber)).headSha
  log.info(`${outcome.state}: ${outcome.description}`)
  await safeSetStatus(api, log, sha, outcome.state, config.statusContext, outcome.description, ctx.runUrl)
}

/** Gate reasons for a started run all contain this phrase. */
const RUNNING_PHRASE = 'running full CI'

/** Most PRs one sweep looks at, to keep each scheduled run short. */
export const MAX_PRS_PER_SWEEP = 30

export interface SweepResult {
  started: number[]
  checked: number
}

/**
 * Scheduled mode. For each open PR that TurnGate is holding (status pending,
 * not already running), re-checks the rules and, if the round has settled,
 * starts the CI workflow for that PR with workflow_dispatch.
 */
export async function runSweep(api: GitHubApi, config: Config, log: Logger, now = new Date()): Promise<SweepResult> {
  const pulls = (await api.listOpenPulls()).filter((p) => !p.draft && !p.fromFork).slice(0, MAX_PRS_PER_SWEEP)
  const started: number[] = []

  for (const pull of pulls) {
    const status = await api.getStatus(pull.headSha, config.statusContext)
    if (!status) {
      log.info(`PR #${pull.number}: no ${config.statusContext} status yet, skipping.`)
      continue
    }
    if (status.state !== 'pending' || status.description.includes(RUNNING_PHRASE)) {
      log.info(`PR #${pull.number}: ${status.state}, ${status.description} Nothing to do.`)
      continue
    }

    const facts = await gatherFacts(api, { eventName: 'schedule', sha: pull.headSha }, pull.number, config, now)
    const decision = decide(facts, config)
    if (!decision.run) {
      log.info(`PR #${pull.number}: ${decision.reason}`)
      continue
    }

    try {
      await api.dispatchWorkflow(config.workflow, pull.headRef, { pr: String(pull.number) })
      started.push(pull.number)
      log.info(`PR #${pull.number}: ${decision.reason} Started ${config.workflow}.`)
    } catch (err) {
      log.warning(`PR #${pull.number}: could not start ${config.workflow}: ${(err as Error).message}`)
    }
  }

  return { started, checked: pulls.length }
}
