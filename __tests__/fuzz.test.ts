/**
 * Property-based (fuzz) tests: fast-check feeds each function thousands of
 * random inputs, including the PR comment text and file paths TurnGate gets
 * from GitHub, and checks rules that must always hold.
 */
import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { isRunCommand } from '../src/config.js'
import { globToRegExp, matchesAny } from '../src/glob.js'
import { isAddressed, stripHtml, summarize } from '../src/github.js'

/** One path segment as GitHub lists it: no "/", no glob characters, not "." or "..". */
const segment = fc.stringMatching(/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,11}$/)
const path = fc.array(segment, { minLength: 1, maxLength: 5 }).map((s) => s.join('/'))
const hex = fc.stringMatching(/^[0-9a-f]{7,40}$/)

describe('fuzz: glob matching', () => {
  it('never throws, whatever the pattern and path', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (pattern, file) => {
        expect(typeof matchesAny(file, [pattern])).toBe('boolean')
      }),
    )
  })

  it('"**" matches every path', () => {
    fc.assert(fc.property(path, (file) => {
      expect(matchesAny(file, ['**'])).toBe(true)
    }))
  })

  it('a plain path with a "/" matches itself and nothing below it', () => {
    fc.assert(
      fc.property(segment, path, segment, (dir, rest, extra) => {
        const file = `${dir}/${rest}`
        expect(globToRegExp(file).test(file)).toBe(true)
        expect(globToRegExp(file).test(`${file}/${extra}`)).toBe(false)
      }),
    )
  })

  it('"*.md" matches any .md file at any depth, and "*" never crosses "/"', () => {
    fc.assert(
      fc.property(fc.array(segment, { maxLength: 4 }), segment, (dirs, name) => {
        const file = [...dirs, `${name.replace(/\./g, '')}x.md`].join('/')
        expect(matchesAny(file, ['*.md'])).toBe(true)
        expect(globToRegExp('docs/*').test(`docs/${name}/${name}`)).toBe(false)
      }),
    )
  })
})

describe('fuzz: /turngate run parsing', () => {
  it('never throws on any comment', () => {
    fc.assert(fc.property(fc.string(), (body) => {
      expect(typeof isRunCommand(body)).toBe('boolean')
    }))
  })

  it('accepts the command on the first line, with or without trailing text', () => {
    const rest = fc.string().filter((s) => !s.includes('\n'))
    fc.assert(
      fc.property(rest, fc.string(), (tail, more) => {
        expect(isRunCommand(`/turngate run`)).toBe(true)
        expect(isRunCommand(`/turngate run ${tail}\n${more}`)).toBe(true)
      }),
    )
  })

  it('rejects comments whose first line does not start with the command', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z]{1,8}$/), fc.string(), (word, rest) => {
        expect(isRunCommand(`${word} /turngate run${rest}`)).toBe(false)
        expect(isRunCommand(`> /turngate run`)).toBe(false)
        expect(isRunCommand(`/turngate run${word}`)).toBe(false)
      }),
    )
  })
})

describe('fuzz: review comment text', () => {
  it('stripHtml never leaves "<" or ">" behind', () => {
    fc.assert(
      fc.property(fc.string(), (body) => {
        const out = stripHtml(body)
        expect(out).not.toMatch(/[<>]/)
      }),
    )
  })

  it('summarize returns one line no longer than the limit', () => {
    fc.assert(
      fc.property(fc.string(), fc.integer({ min: 2, max: 200 }), (body, max) => {
        const line = summarize(body, max)
        expect(line.length).toBeLessThanOrEqual(max)
        expect(line).not.toContain('\n')
      }),
    )
  })

  it('isAddressed finds the marker anywhere outside hidden HTML comments', () => {
    const text = fc.string().filter((s) => !s.includes('<!--') && !s.includes('-->'))
    fc.assert(
      fc.property(text, text, hex, (before, after, sha) => {
        expect(isAddressed(`${before}\n✅ Addressed in commit ${sha}\n${after}`)).toBe(true)
        expect(isAddressed(`${before}<!-- Addressed in commit ${sha} -->`)).toBe(
          isAddressed(before),
        )
      }),
    )
  })
})
