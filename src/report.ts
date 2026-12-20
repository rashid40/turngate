import type { FinalState } from './comment.js'

export interface ReportOutcome {
  final: FinalState
  state: 'success' | 'failure' | 'pending'
  description: string
}

/** Turns `${{ job.status }}` from the report step into the final status. */
export function summarizeJobStatus(status: string): ReportOutcome {
  switch (status.trim().toLowerCase()) {
    case 'success':
      return { final: 'success', state: 'success', description: 'Full CI passed.' }
    case 'failure':
      return { final: 'failure', state: 'failure', description: 'Full CI failed.' }
    case 'cancelled':
      // Back to pending (without the running phrase) so the next event can start a run.
      return { final: 'cancelled', state: 'pending', description: 'Full CI was cancelled. Push again or comment /turngate run.' }
    default:
      throw new Error(`Input "job_status" must be the value of \${{ job.status }}, got "${status}".`)
  }
}
