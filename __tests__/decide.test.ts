import { describe, expect, it } from 'vitest'
import { RUN_LABEL } from '../src/config.js'
import { decide, expectedReviewers, normalizeSignal, RUNNING_PHRASE, sameReviewer } from '../src/decide.js'
import { comment, config, facts, OLD, review } from './helpers.js'

describe('decide: explicit cases', () => {
  it('runs for non-PR events', () => {
    const d = decide(facts({ isPullRequest: false }), config())
    expect(d).toMatchObject({ run: true, state: 'pending' })
    expect(d.reason).toContain(RUNNING_PHRASE)
  })

  it('runs when the label is set, even while comments are open or a run is going', () => {
    const d = decide(facts({ labels: [RUN_LABEL], alreadyRunning: true, openComments: [comment()] }), config())
    expect(d.run).toBe(true)
    expect(d.reason).toContain(RUN_LABEL)
  })

  it('runs on the /turngate run command, even while a run is going', () => {
    const d = decide(facts({ commandBy: 'rashid', alreadyRunning: true, openComments: [comment()] }), config())
    expect(d).toMatchObject({ run: true, reason: '/turngate run by @rashid: running full CI.' })
  })

  it('does nothing when full CI already runs for this commit', () => {
    expect(decide(facts({ alreadyRunning: true }), config())).toMatchObject({ run: false, state: 'none' })
  })

  it('holds drafts', () => {
    expect(decide(facts({ draft: true }), config())).toMatchObject({ run: false, state: 'pending' })
  })
})

describe('decide: already failed', () => {
  it('keeps a failure on the same commit instead of running again', () => {
    const d = decide(facts({ alreadyFailed: true, reviews: [review()] }), config())
    expect(d).toMatchObject({ run: false, state: 'none' })
    expect(d.reason).toContain('already failed')
  })

  it('still runs when someone asks for it', () => {
    expect(decide(facts({ alreadyFailed: true, commandBy: 'rashid' }), config()).run).toBe(true)
    expect(decide(facts({ alreadyFailed: true, labels: ['turngate:run'] }), config()).run).toBe(true)
  })
})

describe('decide: already passed', () => {
  it('skips with success when this commit already passed', () => {
    const d = decide(facts({ changedSinceLastPass: [] }), config())
    expect(d).toMatchObject({ run: false, state: 'success', reason: 'This commit already passed full CI.' })
  })

  it('skips with success when only ignored files changed', () => {
    const d = decide(facts({ changedSinceLastPass: ['README.md', 'docs/a.md'] }), config())
    expect(d).toMatchObject({ run: false, state: 'success' })
    expect(d.reason).toContain('only ignored files')
  })

  it('goes on to the round rule when code changed', () => {
    const d = decide(facts({ changedSinceLastPass: ['src/a.ts'] }), config({ ai_reviewers: 'none' }))
    expect(d.run).toBe(true)
  })
})

describe('decide: review round', () => {
  it('runs when there are no AI reviewers at all', () => {
    const d = decide(facts(), config())
    expect(d.run).toBe(true)
    expect(d.reason).toContain('No AI reviewers')
  })

  it('waits for a reviewer that has not reviewed the latest commit', () => {
    const d = decide(facts({ reviews: [review({ commitId: OLD })] }), config())
    expect(d).toMatchObject({ run: false, state: 'pending', waitingFor: ['coderabbitai'] })
    expect(d.reason).toBe('Waiting for coderabbitai to review the latest commit.')
  })

  it('waits for a reviewer known only from recent PRs, before it reviews this one', () => {
    const d = decide(facts({ knownBots: ['coderabbitai[bot]'] }), config())
    expect(d.waitingFor).toEqual(['coderabbitai'])
  })

  it('waits while AI comments are open, even after the reviewer saw the latest commit', () => {
    const open = [comment(), comment({ path: 'src/b.ts' })]
    const d = decide(facts({ reviews: [review()], openComments: open }), config())
    expect(d).toMatchObject({ run: false, open })
    expect(d.reason).toBe('2 AI comments open.')
  })

  it('adds notes only for reviewers still missing, and links review summaries', () => {
    const d = decide(
      facts({
        reviews: [review({ commitId: OLD, summaryUrl: 'https://x/r1' }), review({ commitId: OLD })],
        reviewerNotes: [
          { reviewer: 'coderabbitai', note: 'Skipped.' },
          { reviewer: 'other', note: 'Not waited for.' },
        ],
      }),
      config(),
    )
    expect(d.notes).toEqual([{ reviewer: 'coderabbitai', note: 'Skipped.' }])
    expect(d.summaries).toEqual([{ reviewer: 'coderabbitai', url: 'https://x/r1' }])
    expect(d.reason).toBe('Waiting for coderabbitai to review the latest commit. coderabbitai may not review it by itself.')
  })

  it('reports both open comments and missing reviews', () => {
    const d = decide(facts({ reviews: [review({ commitId: OLD })], openComments: [comment()] }), config())
    expect(d.reason).toBe('1 AI comment open, waiting for coderabbitai to review the latest commit.')
  })

  it('runs once the reviewer saw the latest commit and nothing is open', () => {
    const d = decide(facts({ reviews: [review({ commitId: OLD }), review()] }), config())
    expect(d.run).toBe(true)
    expect(d.reason).toContain('Review round finished')
  })

  it('accepts a finished check as the done signal', () => {
    const d = decide(facts({ reviews: [review({ commitId: OLD })], doneSignals: ['coderabbit'] }), config())
    expect(d.run).toBe(true)
  })

  it('ignores open comments from people and from reviewers not waited for', () => {
    const d = decide(
      facts({ reviews: [review()], openComments: [comment({ author: 'alice' })] }),
      config({ ai_reviewers: 'coderabbitai' }),
    )
    expect(d.run).toBe(true)
  })

  it('with a configured list, waits for exactly those reviewers', () => {
    const d = decide(facts({ reviews: [review()] }), config({ ai_reviewers: 'coderabbitai, copilot' }))
    expect(d.waitingFor).toEqual(['copilot'])
  })

  it('with "none", never waits', () => {
    const d = decide(facts({ reviews: [review({ commitId: OLD })], openComments: [comment()] }), config({ ai_reviewers: 'none' }))
    expect(d.run).toBe(true)
  })
})

describe('expectedReviewers', () => {
  it('merges bots from reviews, requests and recent PRs, without duplicates or non-AI bots', () => {
    const got = expectedReviewers(config(), {
      reviews: [review(), review({ reviewer: 'alice', isBot: false }), review({ reviewer: 'github-actions' })],
      knownBots: ['Copilot', 'copilot-pull-request-reviewer[bot]', 'coderabbitai[bot]', 'dependabot[bot]'],
    })
    expect(got).toEqual(['coderabbitai', 'copilot'])
  })

  it('returns the configured list as is', () => {
    expect(expectedReviewers(config({ ai_reviewers: 'qodo' }), { reviews: [review()], knownBots: [] })).toEqual(['qodo'])
  })
})

describe('sameReviewer', () => {
  it.each([
    ['coderabbitai', 'CodeRabbit', true],
    ['copilot', 'copilot-pull-request-reviewer[bot]', true],
    ['copilot-pull-request-reviewer', 'Copilot', true],
    ['qodo-merge-pro', 'qodo', true],
    ['abc', 'abcdef', false],
    ['sonarqubecloud', 'coderabbitai', false],
  ])('%s vs %s -> %s', (a, b, want) => {
    expect(sameReviewer(a, b)).toBe(want)
  })

  it('normalizeSignal drops spaces and [bot]', () => {
    expect(normalizeSignal('Code Rabbit[bot]')).toBe('coderabbit')
  })
})
