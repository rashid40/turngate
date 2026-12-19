import { parseConfig, type Config } from '../src/config.js'
import type { Facts, Review } from '../src/decide.js'

export const NOW = new Date('2026-12-19T12:00:00Z')
export const HEAD = 'head000000000000000000000000000000000000'
export const OLD = 'old0000000000000000000000000000000000000'

export function minutesAgo(m: number): Date {
  return new Date(NOW.getTime() - m * 60_000)
}

export function config(overrides: Record<string, string> = {}): Config {
  const defaults: Record<string, string> = {
    quiet_minutes: '10',
    max_wait_minutes: '60',
    ai_reviewers: 'auto',
    ignore_paths: '**/*.md, docs/**',
    request_ai_rereview: 'false',
    status_context: 'turngate',
  }
  const all = { ...defaults, ...overrides }
  return parseConfig((name) => all[name] ?? '')
}

export function review(overrides: Partial<Review> = {}): Review {
  return {
    reviewer: 'coderabbitai',
    isBot: true,
    commitId: HEAD,
    state: 'COMMENTED',
    ...overrides,
  }
}

/** Builds facts; unless given, doneSignals come from the reviews on the head commit. */
export function facts(overrides: Partial<Facts> = {}): Facts {
  const reviews = overrides.reviews ?? []
  const headSha = overrides.headSha ?? HEAD
  return {
    event: 'pull_request',
    action: 'synchronize',
    isPullRequest: true,
    draft: false,
    headSha: HEAD,
    lastPushAt: minutesAgo(1),
    now: NOW,
    reviews: [],
    doneSignals: reviews.filter((r) => r.commitId === headSha).map((r) => r.reviewer),
    inlineCommentsOnHead: [],
    labels: [],
    changedSinceLastPass: null,
    ...overrides,
  }
}
