import { parseConfig, type Config } from '../src/config.js'
import type { Facts, OpenComment, Review } from '../src/decide.js'

export const HEAD = 'head000000000000000000000000000000000000'
export const OLD = 'old0000000000000000000000000000000000000'

export function config(overrides: Record<string, string> = {}): Config {
  const all: Record<string, string> = { ai_reviewers: 'auto', ignore_paths: '**/*.md, docs/**', ...overrides }
  return parseConfig((name) => all[name] ?? '')
}

export function review(overrides: Partial<Review> = {}): Review {
  return { reviewer: 'coderabbitai', isBot: true, commitId: HEAD, state: 'COMMENTED', ...overrides }
}

export function comment(overrides: Partial<OpenComment> = {}): OpenComment {
  return { author: 'coderabbitai', path: 'src/a.ts', line: 3, url: 'https://x/c1', summary: 'Fix it', ...overrides }
}

/** Builds facts; unless given, doneSignals come from the reviews on the head commit. */
export function facts(overrides: Partial<Facts> = {}): Facts {
  const reviews = overrides.reviews ?? []
  const headSha = overrides.headSha ?? HEAD
  return {
    isPullRequest: true,
    draft: false,
    headSha: HEAD,
    labels: [],
    reviews: [],
    knownBots: [],
    requestedBots: [],
    doneSignals: reviews.filter((r) => r.commitId === headSha).map((r) => r.reviewer),
    openComments: [],
    reviewerNotes: [],
    alreadyRunning: false,
    changedSinceLastPass: null,
    ...overrides,
  }
}
