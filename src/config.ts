export interface Config {
  /** Normalized reviewer logins, "auto" to detect them, or [] ("none") to wait for nobody. */
  aiReviewers: 'auto' | string[]
  ignorePaths: string[]
  /** PR comment to post once per new commit that an AI reviewer has not reviewed, e.g. "@coderabbitai review". */
  reviewCommand?: string
  /** Set in the report step: the value of `${{ job.status }}`. */
  jobStatus?: string
}

/** Name of the commit status TurnGate posts. Make it a required check. */
export const STATUS_CONTEXT = 'turngate'

/** Label that starts full CI right away. TurnGate removes it once used. */
export const RUN_LABEL = 'turngate:run'

/** PR comment that starts full CI right away. */
export const RUN_COMMAND = '/turngate run'

/** True when the first line of a comment is the run command. */
export function isRunCommand(body: string): boolean {
  const first = body.trim().split('\n')[0]?.trim().toLowerCase() ?? ''
  return first === RUN_COMMAND || first.startsWith(`${RUN_COMMAND} `)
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

export function parseConfig(input: InputReader): Config {
  const reviewersRaw = input('ai_reviewers').trim().toLowerCase()
  let aiReviewers: Config['aiReviewers']
  if (reviewersRaw === '' || reviewersRaw === 'auto') aiReviewers = 'auto'
  else if (reviewersRaw === 'none') aiReviewers = []
  else aiReviewers = [...new Set(splitList(reviewersRaw).map(normalizeLogin))]

  const ignoreRaw = input('ignore_paths')
  const jobStatus = input('job_status').trim()
  const reviewCommand = input('review_command').trim()

  return {
    aiReviewers,
    ignorePaths: ignoreRaw.trim() === '' ? [] : splitList(ignoreRaw),
    jobStatus: jobStatus === '' ? undefined : jobStatus,
    reviewCommand: reviewCommand === '' ? undefined : reviewCommand,
  }
}
