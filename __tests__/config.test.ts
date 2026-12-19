import { describe, expect, it } from 'vitest'
import { normalizeLogin, parseConfig, splitList } from '../src/config.js'

const reader = (values: Record<string, string>) => (name: string) => values[name] ?? ''

describe('parseConfig', () => {
  it('uses defaults when inputs are empty', () => {
    expect(parseConfig(reader({}))).toEqual({
      mode: 'gate',
      quietMinutes: 10,
      maxWaitMinutes: 60,
      aiReviewers: 'auto',
      ignorePaths: [],
      requestAiRereview: false,
      statusContext: 'turngate',
      prNumber: undefined,
      results: undefined,
      workflow: '',
      jobStatus: undefined,
    })
  })

  it('parses every input', () => {
    const c = parseConfig(
      reader({
        mode: 'Report',
        quiet_minutes: '5',
        max_wait_minutes: '30',
        ai_reviewers: 'CodeRabbitAI[bot], copilot-pull-request-reviewer\ncoderabbitai',
        ignore_paths: '*.md\ndocs/**',
        request_ai_rereview: 'TRUE',
        status_context: 'ci/turngate',
        pr_number: '42',
        results: '{}',
        workflow: 'build.yml',
        job_status: 'success',
      }),
    )
    expect(c).toEqual({
      mode: 'report',
      quietMinutes: 5,
      maxWaitMinutes: 30,
      aiReviewers: ['coderabbitai', 'copilot-pull-request-reviewer'],
      ignorePaths: ['*.md', 'docs/**'],
      requestAiRereview: true,
      statusContext: 'ci/turngate',
      prNumber: 42,
      results: '{}',
      workflow: 'build.yml',
      jobStatus: 'success',
    })
  })

  it('accepts sweep mode', () => {
    expect(parseConfig(reader({ mode: 'sweep' })).mode).toBe('sweep')
  })

  it.each([
    [{ mode: 'nope' }, /mode/],
    [{ quiet_minutes: 'ten' }, /quiet_minutes/],
    [{ quiet_minutes: '-1' }, /quiet_minutes/],
    [{ quiet_minutes: '20', max_wait_minutes: '10' }, /max_wait_minutes/],
    [{ request_ai_rereview: 'yes' }, /request_ai_rereview/],
    [{ pr_number: '1.5' }, /pr_number/],
    [{ pr_number: '0' }, /pr_number/],
  ])('rejects bad input %o', (values, message) => {
    expect(() => parseConfig(reader(values))).toThrow(message)
  })
})

describe('helpers', () => {
  it('splitList handles commas, newlines and blanks', () => {
    expect(splitList(' a, b\n\n c ,')).toEqual(['a', 'b', 'c'])
  })

  it('normalizeLogin strips [bot] and lowercases', () => {
    expect(normalizeLogin(' Copilot[bot] ')).toBe('copilot')
  })
})
