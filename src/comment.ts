import { RUN_COMMAND, RUN_LABEL } from './config.js'
import type { Decision } from './decide.js'

/** Hidden marker that identifies TurnGate's own PR comment. */
export const COMMENT_MARKER = '<!-- turngate -->'

export type FinalState = 'success' | 'failure' | 'cancelled'

function shortSha(sha: string): string {
  return sha.slice(0, 7)
}

/** The comment TurnGate keeps on the PR while it holds full CI. Written for people and agents alike. */
export function waitingComment(decision: Decision, headSha: string): string {
  const lines = [COMMENT_MARKER, '### ⏸ TurnGate: full CI is waiting', '']
  lines.push(`The AI review round on \`${shortSha(headSha)}\` is not finished yet.`, '')

  if (decision.open.length > 0) {
    lines.push(`**${decision.open.length} AI comment${decision.open.length === 1 ? ' is' : 's are'} still open:**`, '')
    for (const c of decision.open) {
      const where = c.line === null ? c.path : `${c.path}:${c.line}`
      lines.push(`- [ ] [\`${where}\`](${c.url}) **${c.author}**: ${c.summary}`)
    }
    lines.push('')
  }
  if (decision.waitingFor.length > 0) {
    lines.push(`**Waiting for ${decision.waitingFor.join(', ')} to review the latest commit.**`, '')
  }

  lines.push('**What to do:**', '')
  if (decision.open.length > 0) {
    lines.push(
      '1. Fix a comment and push. A comment counts as fixed once the code under it changes.',
      `2. Skipping a comment on purpose? Resolve its conversation. Resolving alone does not start CI, so if nothing else is left, comment \`${RUN_COMMAND}\`.`,
    )
  } else {
    lines.push('1. Nothing. Full CI starts by itself once the review arrives.', '2. If the reviewer does not review new pushes by itself, re-request its review.')
  }
  lines.push(`3. Need full CI now anyway? Comment \`${RUN_COMMAND}\` or add the label \`${RUN_LABEL}\`.`, '')
  lines.push('Full CI runs by itself once every AI reviewer has reviewed the latest commit and no AI comments are open.')
  return lines.join('\n')
}

export function runningComment(headSha: string, reason: string): string {
  return [COMMENT_MARKER, '### ▶ TurnGate: full CI is running', '', `On \`${shortSha(headSha)}\`. ${reason}`].join('\n')
}

export function finalComment(headSha: string, state: FinalState): string {
  const title = {
    success: '### ✅ TurnGate: full CI passed',
    failure: '### ❌ TurnGate: full CI failed',
    cancelled: '### ⏹ TurnGate: full CI was cancelled',
  }[state]
  const next = {
    success: 'Ready to merge as far as CI is concerned.',
    failure: 'Fix the failure and push. Full CI runs again once the review round is over.',
    cancelled: `Push again or comment \`${RUN_COMMAND}\` to run it again.`,
  }[state]
  return [COMMENT_MARKER, title, '', `On \`${shortSha(headSha)}\`. ${next}`].join('\n')
}
