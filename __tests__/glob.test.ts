import { describe, expect, it } from 'vitest'
import { globToRegExp, matchesAny } from '../src/glob.js'

describe('glob', () => {
  it.each([
    ['*.md', 'README.md', true],
    ['*.md', 'docs/deep/guide.md', true],
    ['*.md', 'src/app.ts', false],
    ['docs/**', 'docs/a/b.png', true],
    ['docs/**', 'src/docs/a.md', false],
    ['docs/', 'docs/a.txt', true],
    ['**/*.md', 'README.md', true],
    ['**/*.md', 'a/b/c.md', true],
    ['src/*.ts', 'src/app.ts', true],
    ['src/*.ts', 'src/lib/app.ts', false],
    ['src/**/*.ts', 'src/app.ts', true],
    ['src/**/*.ts', 'src/lib/deep/app.ts', true],
    ['file?.txt', 'file1.txt', true],
    ['file?.txt', 'file10.txt', false],
    ['./LICENSE', 'LICENSE', true],
    ['/LICENSE', 'LICENSE', true],
    ['a+b(c).md', 'a+b(c).md', true],
    ['a+b(c).md', 'aab(c).md', false],
  ])('%s vs %s -> %s', (pattern, path, expected) => {
    expect(globToRegExp(pattern).test(path)).toBe(expected)
  })

  it('caches compiled patterns', () => {
    expect(globToRegExp('*.md')).toBe(globToRegExp('*.md'))
  })

  it('matchesAny', () => {
    expect(matchesAny('docs/x.png', ['*.md', 'docs/**'])).toBe(true)
    expect(matchesAny('src/x.ts', ['*.md', 'docs/**'])).toBe(false)
    expect(matchesAny('src/x.ts', [])).toBe(false)
  })
})
