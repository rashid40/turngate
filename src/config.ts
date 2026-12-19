export type Mode = 'gate' | 'report' | 'sweep'

export interface Config {
  mode: Mode
  quietMinutes: number
  maxWaitMinutes: number
  /** Normalized reviewer logins, or "auto" to wait for any bot that reviewed the PR. */
  aiReviewers: 'auto' | string[]
  ignorePaths: string[]
  requestAiRereview: boolean
  statusContext: string
  prNumber?: number
  /** JSON of `needs` from the workflow, used in report mode. */
  results?: string
  /** Workflow file to start for settled PRs, e.g. "ci.yml". Empty = sweep uses ci.yml, relay uses the current workflow. */
  workflow: string
  /** `${{ job.status }}` for report mode in a single-job setup. */
  jobStatus?: string
}

export type InputReader = (name: string) => string

export function splitList(value: string): string[] {
  return value
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

/** "coderabbitai[bot]" -> "coderabbitai"; case-insensitive. */
export function normalizeLogin(login: string): string {
  return login.trim().toLowerCase().replace(/\[bot\]$/, '')
}

function parseMinutes(name: string, raw: string, fallback: number): number {
  if (raw.trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`Input "${name}" must be a number of minutes (0 or more), got "${raw}".`)
  }
  return n
}

function parseBool(name: string, raw: string): boolean {
  const v = raw.trim().toLowerCase()
  if (v === '' || v === 'false') return false
  if (v === 'true') return true
  throw new Error(`Input "${name}" must be "true" or "false", got "${raw}".`)
}

export function parseConfig(input: InputReader): Config {
  const modeRaw = input('mode').trim().toLowerCase() || 'gate'
  if (modeRaw !== 'gate' && modeRaw !== 'report' && modeRaw !== 'sweep') {
    throw new Error(`Input "mode" must be "gate", "report" or "sweep", got "${modeRaw}".`)
  }

  const quietMinutes = parseMinutes('quiet_minutes', input('quiet_minutes'), 10)
  const maxWaitMinutes = parseMinutes('max_wait_minutes', input('max_wait_minutes'), 60)
  if (maxWaitMinutes < quietMinutes) {
    throw new Error(
      `Input "max_wait_minutes" (${maxWaitMinutes}) must not be less than "quiet_minutes" (${quietMinutes}).`,
    )
  }

  const reviewersRaw = input('ai_reviewers').trim()
  const aiReviewers =
    reviewersRaw === '' || reviewersRaw.toLowerCase() === 'auto'
      ? 'auto'
      : [...new Set(splitList(reviewersRaw).map(normalizeLogin))]

  const ignoreRaw = input('ignore_paths')
  const ignorePaths = ignoreRaw.trim() === '' ? [] : splitList(ignoreRaw)

  const prRaw = input('pr_number').trim()
  let prNumber: number | undefined
  if (prRaw !== '') {
    prNumber = Number(prRaw)
    if (!Number.isInteger(prNumber) || prNumber <= 0) {
      throw new Error(`Input "pr_number" must be a positive whole number, got "${prRaw}".`)
    }
  }

  const results = input('results').trim()

  return {
    mode: modeRaw,
    quietMinutes,
    maxWaitMinutes,
    aiReviewers,
    ignorePaths,
    requestAiRereview: parseBool('request_ai_rereview', input('request_ai_rereview')),
    statusContext: input('status_context').trim() || 'turngate',
    prNumber,
    results: results === '' ? undefined : results,
    workflow: input('workflow').trim(),
    jobStatus: input('job_status').trim() || undefined,
  }
}
