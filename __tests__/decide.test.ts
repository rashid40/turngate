import { describe, expect, it } from 'vitest'
import { decide, expectedReviewers, RUN_LABEL } from '../src/decide.js'
import { config, facts, minutesAgo, OLD, review } from './helpers.js'

describe('decide: explicit triggers', () => {
  it('always runs for non-PR events such as a push to main', () => {
    const d = decide(facts({ isPullRequest: false, event: 'push' }), config())
    expect(d.run).toBe(true)
  })

  it('runs when started manually', () => {
    const d = decide(facts({ event: 'workflow_dispatch' }), config())
    expect(d).toMatchObject({ run: true, reason: expect.stringContaining('manually') })
  })

  it('runs when the turngate:run label is set, even on a fresh push', () => {
    const d = decide(facts({ labels: [RUN_LABEL] }), config())
    expect(d.run).toBe(true)
  })

  it('runs when the PR is marked ready for review', () => {
    const d = decide(facts({ action: 'ready_for_review' }), config())
    expect(d.run).toBe(true)
  })
})

describe('decide: drafts', () => {
  it('waits on drafts', () => {
    const d = decide(facts({ draft: true, lastPushAt: minutesAgo(30) }), config())
    expect(d).toMatchObject({ run: false, state: 'pending', reason: expect.stringContaining('Draft') })
  })

  it('a label still overrides draft', () => {
    expect(decide(facts({ draft: true, labels: [RUN_LABEL] }), config()).run).toBe(true)
  })
})

describe('decide: already passed', () => {
  it('skips with success when the head itself already passed', () => {
    const d = decide(facts({ changedSinceLastPass: [], lastPushAt: minutesAgo(30) }), config())
    expect(d).toEqual({ run: false, state: 'success', reason: 'This commit already passed full CI.' })
  })

  it('skips with success when only ignored files changed since the last pass', () => {
    const d = decide(facts({ changedSinceLastPass: ['README.md', 'docs/setup.md'] }), config())
    expect(d).toMatchObject({ run: false, state: 'success', reason: expect.stringContaining('only ignored files') })
  })

  it('does not skip when a code file changed', () => {
    const d = decide(
      facts({ changedSinceLastPass: ['README.md', 'src/app.ts'], lastPushAt: minutesAgo(30) }),
      config(),
    )
    expect(d.run).toBe(true)
  })

  it('does not skip when nothing has passed yet', () => {
    const d = decide(facts({ changedSinceLastPass: null }), config())
    expect(d.state).toBe('pending')
  })

  it('treats every change as relevant when ignore_paths is empty', () => {
    const d = decide(facts({ changedSinceLastPass: ['README.md'] }), config({ ignore_paths: '' }))
    expect(d).toMatchObject({ run: false, state: 'pending' })
  })
})

describe('decide: quiet period without AI reviewers', () => {
  it('waits right after a push', () => {
    const d = decide(facts({ lastPushAt: minutesAgo(1) }), config())
    expect(d).toMatchObject({ run: false, state: 'pending', reason: expect.stringContaining('last push 1 min ago') })
  })

  it('runs once the quiet period has passed', () => {
    const d = decide(facts({ lastPushAt: minutesAgo(10) }), config())
    expect(d).toMatchObject({ run: true, reason: expect.stringContaining('No pushes for 10 min') })
  })

  it('with quiet_minutes 0 behaves like normal CI', () => {
    const d = decide(facts({ lastPushAt: minutesAgo(0) }), config({ quiet_minutes: '0' }))
    expect(d.run).toBe(true)
  })

  it('handles clock skew (commit date in the future) as zero quiet time', () => {
    const d = decide(facts({ lastPushAt: minutesAgo(-5) }), config())
    expect(d).toMatchObject({ run: false, reason: expect.stringContaining('last push 0 min ago') })
  })
})

describe('decide: AI review rounds', () => {
  it('waits while a bot that reviewed before has not reviewed the latest commit', () => {
    const d = decide(facts({ reviews: [review({ commitId: OLD })] }), config())
    expect(d).toMatchObject({ run: false, reason: 'Waiting for coderabbitai to review the latest commit.' })
  })

  it('runs when the round ends with a clean review', () => {
    const d = decide(facts({ reviews: [review({ commitId: OLD, commentCount: 3 }), review()] }), config())
    expect(d).toMatchObject({ run: true, reason: expect.stringContaining('no new comments') })
  })

  it('counts an approval with a summary body as clean', () => {
    const d = decide(facts({ reviews: [review({ state: 'APPROVED', hasBody: true })] }), config())
    expect(d.run).toBe(true)
  })

  it('waits for fixes when the review on the latest commit has comments', () => {
    const d = decide(facts({ reviews: [review({ commentCount: 2 })] }), config())
    expect(d).toMatchObject({ run: false, reason: expect.stringContaining('Waiting for fixes') })
  })

  it('treats a summary-only comment review as not clean', () => {
    const d = decide(facts({ reviews: [review({ hasBody: true })] }), config())
    expect(d.run).toBe(false)
  })

  it('treats changes requested as not clean', () => {
    const d = decide(facts({ reviews: [review({ state: 'CHANGES_REQUESTED' })] }), config())
    expect(d.run).toBe(false)
  })

  it('runs when reviewers are done and the PR has been quiet, even with comments', () => {
    const d = decide(facts({ reviews: [review({ commentCount: 2 })], lastPushAt: minutesAgo(12) }), config())
    expect(d).toMatchObject({ run: true, reason: expect.stringContaining('Reviewers done') })
  })

  it('waits for every configured reviewer', () => {
    const d = decide(
      facts({ reviews: [review()] }),
      config({ ai_reviewers: 'coderabbitai, copilot-pull-request-reviewer' }),
    )
    expect(d).toMatchObject({ run: false, reason: expect.stringContaining('copilot-pull-request-reviewer') })
  })

  it('matches Copilot by either login', () => {
    const d = decide(
      facts({ reviews: [review({ reviewer: 'copilot' })] }),
      config({ ai_reviewers: 'copilot-pull-request-reviewer' }),
    )
    expect(d.run).toBe(true)
  })

  it('ignores reviews by people when auto-detecting', () => {
    const d = decide(
      facts({ reviews: [review({ reviewer: 'alice', isBot: false, commitId: OLD })], lastPushAt: minutesAgo(10) }),
      config(),
    )
    expect(d.run).toBe(true)
  })

  it('max wait overrides a stuck reviewer', () => {
    const d = decide(facts({ reviews: [review({ commitId: OLD })], lastPushAt: minutesAgo(60) }), config())
    expect(d).toMatchObject({ run: true, reason: expect.stringContaining('max wait') })
  })
})

describe('expectedReviewers', () => {
  it('returns the configured list as is', () => {
    expect(expectedReviewers(config({ ai_reviewers: 'b, a' }), [])).toEqual(['b', 'a'])
  })

  it('auto-detects unique bots, sorted', () => {
    const reviews = [review({ reviewer: 'zbot' }), review({ reviewer: 'abot' }), review({ reviewer: 'zbot' })]
    expect(expectedReviewers(config(), reviews)).toEqual(['abot', 'zbot'])
  })
})
