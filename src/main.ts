import * as core from '@actions/core'
import * as github from '@actions/github'
import { parseConfig } from './config.js'
import { createApi } from './octokit.js'
import { runGate, runReport, runSweep, type EventContext } from './run.js'

async function main(): Promise<void> {
  try {
    const config = parseConfig((name) => core.getInput(name))
    const token = core.getInput('token', { required: true })
    const ctx = github.context
    const api = createApi(github.getOctokit(token), ctx.repo.owner, ctx.repo.repo)

    const payloadPr = (ctx.payload.pull_request ??
      // check_run / check_suite events list the PRs the commit belongs to.
      (ctx.payload.check_run as { pull_requests?: { number: number }[] } | undefined)?.pull_requests?.[0] ??
      (ctx.payload.check_suite as { pull_requests?: { number: number }[] } | undefined)?.pull_requests?.[0]) as
      | { number?: number }
      | undefined
    // Runs started by the sweep pass the PR number as a workflow_dispatch input.
    const inputs = ctx.payload.inputs as Record<string, unknown> | undefined
    const dispatchedPr = Number(inputs?.pr)
    const eventContext: EventContext = {
      eventName: ctx.eventName,
      action: typeof ctx.payload.action === 'string' ? ctx.payload.action : undefined,
      prNumber: payloadPr?.number ?? (Number.isInteger(dispatchedPr) && dispatchedPr > 0 ? dispatchedPr : undefined),
      sha: ctx.sha,
      runUrl: `${ctx.serverUrl}/${ctx.repo.owner}/${ctx.repo.repo}/actions/runs/${ctx.runId}`,
      // "owner/repo/.github/workflows/ci.yml@refs/heads/main" -> "ci.yml"
      workflowFile: process.env.GITHUB_WORKFLOW_REF?.split('@')[0]?.split('/').pop(),
    }
    const log = { info: core.info, warning: core.warning }

    if (config.mode === 'sweep') {
      const result = await runSweep(api, config, log)
      core.setOutput('started', result.started.join(','))
      core.info(`Checked ${result.checked} PRs, started CI for ${result.started.length}.`)
      return
    }

    if (config.mode === 'report') {
      await runReport(api, eventContext, config, log)
      return
    }

    const result = await runGate(api, eventContext, config, log)
    core.setOutput('run', result.run ? 'true' : 'false')
    core.setOutput('reason', result.reason)
    await core.summary.addHeading('TurnGate', 3).addRaw(result.reason).write()
  } catch (err) {
    core.setFailed(err instanceof Error ? err.message : String(err))
  }
}

void main()
