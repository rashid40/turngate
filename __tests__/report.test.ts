import { describe, expect, it } from 'vitest'
import { summarizeResults } from '../src/report.js'

const needs = (gateRun: string, jobs: Record<string, string>, gateResult = 'success') =>
  JSON.stringify({
    gate: { result: gateResult, outputs: { run: gateRun } },
    ...Object.fromEntries(Object.entries(jobs).map(([k, v]) => [k, { result: v, outputs: {} }])),
  })

describe('summarizeResults', () => {
  it('does nothing when the gate did not start full CI', () => {
    expect(summarizeResults(needs('false', { test: 'skipped' }))).toMatchObject({ post: false })
  })

  it('reports success when all jobs pass or are skipped', () => {
    expect(summarizeResults(needs('true', { test: 'success', e2e: 'skipped' }))).toEqual({
      post: true,
      state: 'success',
      description: 'Full CI passed.',
    })
  })

  it('reports failure and names failed jobs', () => {
    expect(summarizeResults(needs('true', { test: 'failure', lint: 'success', e2e: 'failure' }))).toEqual({
      post: true,
      state: 'failure',
      description: 'Full CI failed: test, e2e.',
    })
  })

  it('stays quiet when a job was cancelled', () => {
    expect(summarizeResults(needs('true', { test: 'cancelled', e2e: 'failure' }))).toMatchObject({ post: false })
  })

  it('fails when the gate itself failed', () => {
    expect(summarizeResults(needs('', {}, 'failure'))).toMatchObject({ post: true, state: 'failure' })
  })

  it('rejects invalid JSON and missing gate', () => {
    expect(() => summarizeResults('not json')).toThrow(/toJSON/)
    expect(() => summarizeResults('[]')).toThrow(/toJSON/)
    expect(() => summarizeResults('{"test":{"result":"success"}}')).toThrow(/needs/)
  })
})
