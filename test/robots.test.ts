import { describe, expect, it } from 'vitest'
import { isAllowed, parseRobots } from '../src/robots'

const txt = `
User-agent: *
Disallow: /private/
Allow: /private/ok$
Disallow: /*.pdf$
Crawl-delay: 2
Sitemap: https://example.com/sitemap.xml

User-agent: LiftBot
User-agent: Other
Disallow: /no-lift
`

describe('robots', () => {
  it('uses the specific group when one matches', () => {
    const r = parseRobots(txt, 'LiftBot')
    expect(isAllowed(r, new URL('https://e.com/no-lift'))).toBe(false)
    expect(isAllowed(r, new URL('https://e.com/private/x'))).toBe(true)
    expect(r.sitemaps).toEqual(['https://example.com/sitemap.xml'])
  })
  it('falls back to * with longest match and wildcards', () => {
    const r = parseRobots(txt, 'SomeoneElse')
    expect(r.crawlDelay).toBe(2)
    expect(isAllowed(r, new URL('https://e.com/private/x'))).toBe(false)
    expect(isAllowed(r, new URL('https://e.com/private/ok'))).toBe(true)
    expect(isAllowed(r, new URL('https://e.com/private/ok/more'))).toBe(false)
    expect(isAllowed(r, new URL('https://e.com/files/a.pdf'))).toBe(false)
    expect(isAllowed(r, new URL('https://e.com/'))).toBe(true)
  })
  it('allows everything for an empty file', () => {
    expect(isAllowed(parseRobots('', 'LiftBot'), new URL('https://e.com/a'))).toBe(true)
  })
})
