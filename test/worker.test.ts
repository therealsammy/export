import { env } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app as worker, type Env } from '../src/index'
import { clearDnsCache } from '../src/ssrf'
import { resetLocalLimits } from '../src/ratelimit'

type Route = (url: URL, init?: RequestInit) => Response | undefined

const site: Record<string, { status?: number; type?: string; body: string; location?: string }> = {
  'http://shop.test/': { status: 301, body: '', location: 'https://www.shop.test/' },
  'https://www.shop.test/': { type: 'text/html', body: '<main><h1>Shop</h1><p>Hello there.</p><a href="/about">About</a><a href="/secret/x">S</a><a href="https://other.test/">O</a></main>' },
  'https://www.shop.test/robots.txt': { type: 'text/plain', body: 'User-agent: *\nDisallow: /secret/\nSitemap: https://www.shop.test/sitemap.xml' },
  'https://www.shop.test/sitemap.xml': { type: 'application/xml', body: '<sitemapindex><sitemap><loc>https://www.shop.test/pages.xml</loc></sitemap></sitemapindex>' },
  'https://www.shop.test/pages.xml': { type: 'application/xml', body: '<urlset><url><loc>https://shop.test/about</loc></url><url><loc>https://www.shop.test/secret/plan</loc></url><url><loc>https://www.shop.test/</loc></url><url><loc>https://www.shop.test/brochure.pdf</loc></url></urlset>' },
  'https://www.shop.test/about': { type: 'text/html; charset=utf-8', body: '<html><head><title>About us</title></head><body><main><h1>About</h1><p>We sell &amp; ship.</p></main></body></html>' },
  'https://www.shop.test/sneaky': { status: 302, body: '', location: 'http://169.254.169.254/latest' },
}

const route: Route = (url) => {
  if (url.hostname === 'cloudflare-dns.com') {
    const type = url.searchParams.get('type')
    return Response.json({ Answer: type === 'A' ? [{ type: 1, data: '93.184.216.34' }] : [] })
  }
  const hit = site[url.toString()]
  if (!hit) return new Response('nope', { status: 404, headers: { 'content-type': 'text/html' } })
  const headers: Record<string, string> = {}
  if (hit.type) headers['content-type'] = hit.type
  if (hit.location) headers.location = hit.location
  return new Response(hit.body || null, { status: hit.status ?? 200, headers })
}

const seenAgents: string[] = []

beforeEach(() => {
  clearDnsCache()
  resetLocalLimits()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init)
    seenAgents.push(req.headers.get('user-agent') ?? '')
    return route(new URL(req.url), init)!
  })
})
afterEach(() => vi.restoreAllMocks())

async function call(path: string, body?: unknown): Promise<{ status: number; data: any }> {
  const req = new Request(`https://lift.test${path}`, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const res = await worker.fetch(req as Request<unknown, IncomingRequestCfProperties>, env as unknown as Env)
  return { status: res.status, data: await res.json() }
}

describe('worker', () => {
  it('reports config', async () => {
    const { data } = await call('/api/config')
    expect(data).toEqual({ renderAvailable: false, maxPages: 200, minDelayMs: 1000 })
  })

  it('discovers pages through redirects, sitemap indexes and robots.txt', async () => {
    const { status, data } = await call('/api/discover', { url: 'http://shop.test', cap: 10, wholeSite: true })
    expect(status).toBe(200)
    expect(data.source).toBe('sitemap')
    expect(data.start).toBe('https://www.shop.test/')
    expect(data.pages).toEqual(['https://www.shop.test/', 'https://www.shop.test/about'])
    expect(data.blockedByRobots).toBe(1)
    expect(seenAgents.some((a) => a.includes('LiftBot/1.0'))).toBe(true)
  })

  it('extracts a page and returns in-scope, allowed links', async () => {
    const { data } = await call('/api/page', { url: 'https://www.shop.test/', start: 'https://www.shop.test/', scope: '/' })
    expect(data.status).toBe('ok')
    expect(data.markdown).toContain('# Shop')
    expect(data.links).toEqual(['https://www.shop.test/about'])
  })

  it('skips pages robots.txt disallows', async () => {
    const { data } = await call('/api/page', { url: 'https://www.shop.test/secret/plan', start: 'https://www.shop.test/' })
    expect(data.status).toBe('skipped')
  })

  it('refuses off-site pages and private redirects', async () => {
    expect((await call('/api/page', { url: 'https://other.test/', start: 'https://www.shop.test/' })).status).toBe(403)
    const sneaky = await call('/api/page', { url: 'https://www.shop.test/sneaky', start: 'https://www.shop.test/' })
    expect(sneaky.status).toBe(502)
    expect(sneaky.data.code).toBe('offsite')
    expect((await call('/api/discover', { url: 'http://localhost:8787' })).status).toBe(400)
  })

  it('rate limits hammering a single site', async () => {
    const results = []
    for (let i = 0; i < 12; i++) results.push((await call('/api/page', { url: 'https://www.shop.test/about', start: 'https://www.shop.test/' })).status)
    expect(results).toContain(429)
  })

  it('rejects junk input', async () => {
    expect((await call('/api/page', { start: 'x' })).status).toBe(400)
    expect((await call('/api/nope')).status).toBe(404)
  })
})
