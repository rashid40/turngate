/**
 * Minimal glob matcher, kept in-house so the action has no extra runtime
 * dependencies.
 *
 * Supported syntax:
 *   **   any number of characters, including "/"
 *   *    any number of characters except "/"
 *   ?    exactly one character except "/"
 *
 * Like .gitignore, a pattern with no "/" matches at any depth, so "*.md"
 * matches both "README.md" and "docs/guide/intro.md".
 */

const cache = new Map<string, RegExp>()

export function globToRegExp(pattern: string): RegExp {
  const cached = cache.get(pattern)
  if (cached) return cached

  let p = pattern.trim().replace(/^\.\//, '').replace(/^\//, '')
  if (!p.includes('/')) p = `**/${p}`
  if (p.endsWith('/')) p = `${p}**`

  let re = ''
  for (let i = 0; i < p.length; i++) {
    const c = p.charAt(i)
    if (c === '*') {
      if (p[i + 1] === '*') {
        // "**/" matches zero or more directories; a bare "**" matches anything.
        if (p[i + 2] === '/') {
          re += '(?:.*/)?'
          i += 2
        } else {
          re += '.*'
          i += 1
        }
      } else {
        re += '[^/]*'
      }
    } else if (c === '?') {
      re += '[^/]'
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }

  const result = new RegExp(`^${re}$`)
  cache.set(pattern, result)
  return result
}

export function matchesAny(path: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => globToRegExp(pattern).test(path))
}
