import { describe, expect, it } from 'vitest'
import { isRunCommand, normalizeLogin, parseConfig, splitList } from '../src/config.js'

const read = (values: Record<string, string>) => (name: string) => values[name] ?? ''

describe('parseConfig', () => {
  it('uses defaults for empty inputs', () => {
    expect(parseConfig(read({}))).toEqual({ aiReviewers: 'auto', ignorePaths: [], jobStatus: undefined })
  })

  it('parses reviewers, de-duplicates and normalizes them', () => {
    const c = parseConfig(read({ ai_reviewers: 'CodeRabbitAI[bot], coderabbitai\ncopilot' }))
    expect(c.aiReviewers).toEqual(['coderabbitai', 'copilot'])
  })

  it('accepts "auto" and "none" in any case', () => {
    expect(parseConfig(read({ ai_reviewers: 'AUTO' })).aiReviewers).toBe('auto')
    expect(parseConfig(read({ ai_reviewers: ' None ' })).aiReviewers).toEqual([])
  })

  it('reads ignore paths and job status', () => {
    const c = parseConfig(read({ ignore_paths: '*.md\n docs/** ', job_status: ' success ' }))
    expect(c.ignorePaths).toEqual(['*.md', 'docs/**'])
    expect(c.jobStatus).toBe('success')
  })

  it('reads the review command', () => {
    expect(parseConfig(read({ review_command: ' @coderabbitai review ' })).reviewCommand).toBe('@coderabbitai review')
    expect(parseConfig(read({})).reviewCommand).toBeUndefined()
  })
})

describe('isRunCommand', () => {
  it.each([
    ['/turngate run', true],
    ['  /TurnGate Run  ', true],
    ['/turngate run please\nmore text', true],
    ['/turngate running', false],
    ['please /turngate run', false],
    ['', false],
  ])('%j -> %s', (body, want) => {
    expect(isRunCommand(body)).toBe(want)
  })
})

describe('helpers', () => {
  it('splitList drops blanks', () => {
    expect(splitList(' a, ,b\n\nc ')).toEqual(['a', 'b', 'c'])
  })
  it('normalizeLogin strips [bot] and lowercases', () => {
    expect(normalizeLogin(' Copilot[bot] ')).toBe('copilot')
  })
})
