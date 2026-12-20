import * as core from '@actions/core'
import * as github from '@actions/github'
import { isRunCommand, parseConfig } from './config.js'
import { createApi } from './octokit.js'
import { runGate, runReport, type EventContext, type RunCommand } from './run.js'

/** Set by the gate step, read by the report step in the same job. */
const RAN_VARIABLE = 'TURNGATE_RAN'
/** Commit the gate step posted its status on, so the report posts there too. */
const SHA_VARIABLE = 'TURNGATE_STATUS_SHA'

async function main(): Promise<void> {
  try {
    const config = parseConfig((name) => core.getInput(name))
    const token = core.getInput('token', { required: true })
    const ctx = github.context
    const api = createApi(github.getOctokit(token), ctx.repo.owner, ctx.repo.repo)

    // pull_request and pull_request_review carry the PR; issue_comment carries it as an issue;
    // check_run lists the same-repo PRs whose head the check ran on.
    const pr = (ctx.payload.pull_request ??
      (ctx.payload.check_run as { pull_requests?: { number?: number }[] } | undefined)?.pull_requests?.[0]) as
      | { number?: number }
      | undefined
    const issue = ctx.payload.issue as { number?: number; pull_request?: unknown } | undefined
    const comment = ctx.payload.comment as
      | { id: number; body?: string; user?: { login?: string }; author_association?: string }
      | undefined
    const command: RunCommand | undefined =
      ctx.eventName === 'issue_comment' && comment && isRunCommand(comment.body ?? '')
        ? { commentId: comment.id, author: comment.user?.login ?? 'unknown', association: comment.author_association ?? 'NONE' }
        : undefined
    const eventContext: EventContext = {
      eventName: ctx.eventName,
      prNumber: pr?.number ?? (issue?.pull_request ? issue.number : undefined),
      command,
      sha: ctx.sha,
      runUrl: `${ctx.serverUrl}/${ctx.repo.owner}/${ctx.repo.repo}/actions/runs/${ctx.runId}`,
    }
    const log = { info: core.info, warning: core.warning }

    if (config.jobStatus !== undefined) {
      // Unset means the report runs in a separate job, guarded by its own `if:`.
      await runReport(api, eventContext, config, log, process.env[RAN_VARIABLE] !== 'false', process.env[SHA_VARIABLE] || undefined)
      return
    }

    const result = await runGate(api, eventContext, config, log)
    core.exportVariable(RAN_VARIABLE, result.run ? 'true' : 'false')
    core.exportVariable(SHA_VARIABLE, result.statusSha)
    core.setOutput('run', result.run ? 'true' : 'false')
    core.setOutput('reason', result.reason)
    core.setOutput('open_comments', JSON.stringify(result.open))
    core.setOutput('sha', result.sha)
    core.setOutput('status_sha', result.statusSha)
    await core.summary.addHeading('TurnGate', 3).addRaw(result.reason).write()
  } catch (err) {
    core.setFailed(err instanceof Error ? err.message : String(err))
  }
}

void main()
