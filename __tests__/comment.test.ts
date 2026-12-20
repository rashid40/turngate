import { describe, expect, it } from 'vitest'
import { COMMENT_MARKER, finalComment, runningComment, waitingComment } from '../src/comment.js'
import type { Decision } from '../src/decide.js'
import { comment, HEAD } from './helpers.js'

const hold = (overrides: Partial<Decision>): Decision => ({
  run: false,
  state: 'pending',
  reason: 'x',
  waitingFor: [],
  open: [],
  notes: [],
  summaries: [],
  ...overrides,
})

describe('waitingComment', () => {
  it('lists open comments with links and the three actions', () => {
    const body = waitingComment(hold({ open: [comment(), comment({ line: null, path: 'b.ts', author: 'copilot' })] }), HEAD)
    expect(body.startsWith(COMMENT_MARKER)).toBe(true)
    expect(body).toContain('**2 AI comments are still open:**')
    expect(body).toContain('- [ ] [`src/a.ts:3`](https://x/c1) **coderabbitai**: Fix it')
    expect(body).toContain('[`b.ts`]')
    expect(body).toContain('Resolve its conversation')
    expect(body).toContain('turngate:run')
    expect(body).toContain('/turngate run')
    expect(body).toContain('`head000`')
  })

  it('uses singular wording for one comment', () => {
    expect(waitingComment(hold({ open: [comment()] }), HEAD)).toContain('**1 AI comment is still open:**')
  })

  it('explains a wait for a reviewer', () => {
    const body = waitingComment(hold({ waitingFor: ['copilot'] }), HEAD)
    expect(body).toContain('Waiting for copilot to review the latest commit.')
    expect(body).toContain('re-request its review')
    expect(body).not.toContain('still open')
  })

  it('says when a reviewer may not review by itself, and links review summaries', () => {
    const body = waitingComment(
      hold({
        waitingFor: ['coderabbitai'],
        notes: [{ reviewer: 'coderabbitai', note: 'Review skipped: manual review required.' }],
        summaries: [{ reviewer: 'coderabbitai', url: 'https://x/r' }],
      }),
      HEAD,
    )
    expect(body).toContain('- **coderabbitai**: Review skipped: manual review required.')
    expect(body).toContain('1. Ask coderabbitai to review this commit')
    expect(body).not.toContain('3. Need full CI now anyway?')
    expect(body).toContain('[coderabbitai](https://x/r)')
    expect(body).not.toContain('re-request its review')
  })
})

describe('other comments', () => {
  it('running', () => {
    expect(runningComment(HEAD, 'Go.')).toContain('full CI is running')
  })
  it.each([
    ['success', 'passed'],
    ['failure', 'failed'],
    ['cancelled', 'cancelled'],
  ] as const)('final %s', (state, word) => {
    const body = finalComment(HEAD, state)
    expect(body).toContain(COMMENT_MARKER)
    expect(body).toContain(word)
  })
})
