export interface JobResult {
  result: string
  outputs?: Record<string, string>
}

export type ReportOutcome =
  | { post: false; reason: string }
  | { post: true; state: 'success' | 'failure'; description: string }

/**
 * Turns the workflow's `toJSON(needs)` into the final status.
 *
 * - If the gate decided not to run, the gate already posted the status: do nothing.
 * - If any job was cancelled, a newer run will report: do nothing.
 * - If any job failed: failure.
 * - Otherwise: success. A job "skipped" by its own `if:` counts as fine.
 */
export function summarizeResults(json: string, gateJob = 'gate'): ReportOutcome {
  let needs: Record<string, JobResult>
  try {
    needs = JSON.parse(json) as Record<string, JobResult>
  } catch {
    throw new Error('Input "results" must be the JSON from ${{ toJSON(needs) }}.')
  }
  if (typeof needs !== 'object' || needs === null || Array.isArray(needs)) {
    throw new Error('Input "results" must be the JSON from ${{ toJSON(needs) }}.')
  }

  const gate = needs[gateJob]
  if (!gate) {
    throw new Error(`The report job must list "${gateJob}" in its needs.`)
  }
  if (gate.result !== 'success') {
    return { post: true, state: 'failure', description: `The "${gateJob}" job did not succeed.` }
  }
  if (gate.outputs?.run !== 'true') {
    return { post: false, reason: 'The gate did not start full CI this time, so its status stands.' }
  }

  const others = Object.entries(needs).filter(([name]) => name !== gateJob)
  const cancelled = others.filter(([, j]) => j.result === 'cancelled').map(([n]) => n)
  if (cancelled.length > 0) {
    return { post: false, reason: `Cancelled jobs (${cancelled.join(', ')}): a newer run will report.` }
  }
  const failed = others.filter(([, j]) => j.result === 'failure').map(([n]) => n)
  if (failed.length > 0) {
    return { post: true, state: 'failure', description: `Full CI failed: ${failed.join(', ')}.` }
  }
  return { post: true, state: 'success', description: 'Full CI passed.' }
}

/** Single-job setup: the report step passes `${{ job.status }}`. */
export function summarizeJobStatus(status: string): ReportOutcome {
  switch (status.trim().toLowerCase()) {
    case 'success':
      return { post: true, state: 'success', description: 'Full CI passed.' }
    case 'failure':
      return { post: true, state: 'failure', description: 'Full CI failed.' }
    case 'cancelled':
      return { post: false, reason: 'The job was cancelled: a newer run will report.' }
    default:
      throw new Error(`Input "job_status" must be the value of \${{ job.status }}, got "${status}".`)
  }
}
