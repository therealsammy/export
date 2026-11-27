import { describe, expect, it } from 'vitest'
import { parseSitemap, rankChildSitemaps } from '../src/sitemap'
import { inScope, looksLikePage, normalizePageUrl, sameSite, sectionPrefix } from '../src/urls'
import { localLimit, resetLocalLimits } from '../src/ratelimit'

describe('urls', () => {
  it('normalizes and drops tracking params', () => {
    expect(normalizePageUrl('/a?utm_source=x&id=2#top', new URL('https://e.com'))?.toString()).toBe('https://e.com/a?id=2')
    expect(normalizePageUrl('mailto:hi@e.com')).toBeNull()
  })
  it('treats www as the same site', () => {
    expect(sameSite(new URL('https://www.e.com'), new URL('https://e.com'))).toBe(true)
    expect(sameSite(new URL('https://blog.e.com'), new URL('https://e.com'))).toBe(false)
  })
  it('works out section prefixes', () => {
    expect(sectionPrefix(new URL('https://e.com/'))).toBe('/')
    expect(sectionPrefix(new URL('https://e.com/blog'))).toBe('/blog/')
    expect(sectionPrefix(new URL('https://e.com/blog/'))).toBe('/blog/')
    expect(sectionPrefix(new URL('https://e.com/blog/post-1'))).toBe('/blog/')
    const start = new URL('https://e.com/blog/')
    expect(inScope(new URL('https://e.com/blog/x'), start, '/blog/')).toBe(true)
    expect(inScope(new URL('https://e.com/blog'), start, '/blog/')).toBe(true)
    expect(inScope(new URL('https://e.com/about'), start, '/blog/')).toBe(false)
  })
  it('skips files that are not pages', () => {
    expect(looksLikePage(new URL('https://e.com/a.pdf'))).toBe(false)
    expect(looksLikePage(new URL('https://e.com/a'))).toBe(true)
  })
})

describe('sitemaps', () => {
  it('parses urlsets, indexes and CDATA', () => {
    const set = parseSitemap(`<urlset><url><loc>https://e.com/a?x=1&amp;y=2</loc></url><url><loc><![CDATA[ https://e.com/b ]]></loc></url></urlset>`)
    expect(set).toEqual({ isIndex: false, locs: ['https://e.com/a?x=1&y=2', 'https://e.com/b'] })
    expect(parseSitemap(`<sitemapindex><sitemap><loc>https://e.com/s1.xml</loc></sitemap></sitemapindex>`).isIndex).toBe(true)
  })
  it('puts page sitemaps before image sitemaps', () => {
    expect(rankChildSitemaps(['https://e.com/image-sitemap.xml', 'https://e.com/misc.xml', 'https://e.com/page-sitemap.xml'])).toEqual([
      'https://e.com/page-sitemap.xml', 'https://e.com/misc.xml', 'https://e.com/image-sitemap.xml',
    ])
  })
})

describe('local rate limit', () => {
  it('allows up to the max inside the window', () => {
    resetLocalLimits()
    expect(localLimit('k', 2, 1000, 0)).toBe(true)
    expect(localLimit('k', 2, 1000, 10)).toBe(true)
    expect(localLimit('k', 2, 1000, 20)).toBe(false)
    expect(localLimit('k', 2, 1000, 1500)).toBe(true)
  })
})
