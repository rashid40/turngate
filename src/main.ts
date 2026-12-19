import * as core from '@actions/core'
import * as github from '@actions/github'
import { parseConfig } from './config.js'
import { createApi } from './octokit.js'
import { runGate, runReport, type EventContext } from './run.js'

/** Set by the gate step, read by the report step in the same job. */
const RAN_VARIABLE = 'TURNGATE_RAN'

async function main(): Promise<void> {
  try {
    const config = parseConfig((name) => core.getInput(name))
    const token = core.getInput('token', { required: true })
    const ctx = github.context
    const api = createApi(github.getOctokit(token), ctx.repo.owner, ctx.repo.repo)

    // pull_request, pull_request_review and pull_request_review_thread all carry the PR.
    const pr = ctx.payload.pull_request as { number?: number } | undefined
    const eventContext: EventContext = {
      eventName: ctx.eventName,
      prNumber: pr?.number,
      sha: ctx.sha,
      runUrl: `${ctx.serverUrl}/${ctx.repo.owner}/${ctx.repo.repo}/actions/runs/${ctx.runId}`,
    }
    const log = { info: core.info, warning: core.warning }

    if (config.jobStatus !== undefined) {
      // Unset means the report runs in a separate job, guarded by its own `if:`.
      await runReport(api, eventContext, config, log, process.env[RAN_VARIABLE] !== 'false')
      return
    }

    const result = await runGate(api, eventContext, config, log)
    core.exportVariable(RAN_VARIABLE, result.run ? 'true' : 'false')
    core.setOutput('run', result.run ? 'true' : 'false')
    core.setOutput('reason', result.reason)
    core.setOutput('open_comments', JSON.stringify(result.open))
    await core.summary.addHeading('TurnGate', 3).addRaw(result.reason).write()
  } catch (err) {
    core.setFailed(err instanceof Error ? err.message : String(err))
  }
}

void main()
