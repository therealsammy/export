/** Step one of an export: read robots.txt and sitemaps, return the page list. */
import { FetchProblem, guardedFetch, USER_AGENT_TOKEN } from './fetcher'
import { EMPTY_ROBOTS, isAllowed, parseRobots, type Robots } from './robots'
import { parseSitemap, rankChildSitemaps } from './sitemap'
import { inScope, looksLikePage, normalizePageUrl, sectionPrefix } from './urls'

export interface DiscoverResult {
  start: string
  host: string
  scope: string
  source: 'sitemap' | 'crawl'
  pages: string[]
  totalFound: number
  blockedByRobots: number
  sitemaps: string[]
  robots: { found: boolean; crawlDelay: number | null }
  startAllowed: boolean
}

export interface DiscoverOptions {
  infoUrl: string
  cap: number
  wholeSite: boolean
}

const MAX_SITEMAP_FETCHES = 12
const robotsCache = new Map<string, { robots: Robots; at: number }>()

export async function loadRobots(origin: string, infoUrl: string): Promise<Robots> {
  const hit = robotsCache.get(origin)
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.robots
  let robots = EMPTY_ROBOTS
  try {
    const res = await guardedFetch(new URL('/robots.txt', origin), { infoUrl, accept: 'text/plain', maxBytes: 512 * 1024, timeoutMs: 8000 })
    if (res.status >= 200 && res.status < 300 && !/html/i.test(res.contentType)) robots = parseRobots(res.body, USER_AGENT_TOKEN)
    // RFC 9309: a 5xx means "assume everything is disallowed" until it recovers.
    else if (res.status >= 500) robots = { found: true, sitemaps: [], rules: [{ allow: false, pattern: '/', regex: /^\// }] }
  } catch (e) {
    if (!(e instanceof FetchProblem)) throw e
  }
  if (robotsCache.size > 500) robotsCache.clear()
  robotsCache.set(origin, { robots, at: Date.now() })
  return robots
}

export async function discover(startUrl: URL, opts: DiscoverOptions): Promise<DiscoverResult> {
  // Follow the start URL's redirects first (http to https, bare domain to www).
  const landing = await guardedFetch(startUrl, { infoUrl: opts.infoUrl, accept: 'text/html', maxBytes: 4 * 1024 * 1024, stayOnSite: true })
  const start = landing.url
  const robots = await loadRobots(start.origin, opts.infoUrl)
  const scope = opts.wholeSite ? '/' : sectionPrefix(start)

  const queue = robots.sitemaps.length
    ? robots.sitemaps
    : [new URL('/sitemap.xml', start.origin).toString(), new URL('/sitemap_index.xml', start.origin).toString()]
  const seenMaps = new Set<string>()
  const usedMaps: string[] = []
  const found = new Set<string>()
  let blocked = 0
  let fetches = 0

  while (queue.length && fetches < MAX_SITEMAP_FETCHES && found.size < opts.cap * 4) {
    const next = queue.shift()!
    if (seenMaps.has(next)) continue
    seenMaps.add(next)
    const mapUrl = normalizePageUrl(next)
    if (!mapUrl) continue
    fetches += 1
    let xml: string
    try {
      const res = await guardedFetch(mapUrl, { infoUrl: opts.infoUrl, accept: 'application/xml,text/xml', maxBytes: 8 * 1024 * 1024, timeoutMs: 10_000 })
      if (res.status !== 200 || /html/i.test(res.contentType)) continue
      xml = res.body
    } catch (e) {
      if (e instanceof FetchProblem) continue
      throw e
    }
    const parsed = parseSitemap(xml)
    if (parsed.locs.length) usedMaps.push(mapUrl.toString())
    if (parsed.isIndex) {
      queue.unshift(...rankChildSitemaps(parsed.locs))
      continue
    }
    for (const loc of parsed.locs) {
      const url = normalizePageUrl(loc)
      if (!url || !looksLikePage(url) || !inScope(url, start, scope)) continue
      // Keep the scheme and host the site actually serves.
      url.protocol = start.protocol
      url.host = start.host
      if (!isAllowed(robots, url)) {
        blocked += 1
        continue
      }
      found.add(url.toString())
    }
  }

  const startAllowed = isAllowed(robots, start)
  const startKey = start.toString()
  const pages = [...found].sort((a, b) => depth(a) - depth(b))
  if (startAllowed) {
    const i = pages.indexOf(startKey)
    if (i !== -1) pages.splice(i, 1)
    pages.unshift(startKey)
  }
  const source = found.size > 0 ? 'sitemap' : 'crawl'
  return {
    start: startKey,
    host: start.host,
    scope,
    source,
    pages: pages.slice(0, opts.cap),
    totalFound: source === 'sitemap' ? found.size : 1,
    blockedByRobots: blocked,
    sitemaps: usedMaps,
    robots: { found: robots.found, crawlDelay: robots.crawlDelay ?? null },
    startAllowed,
  }
}

function depth(u: string): number {
  return new URL(u).pathname.split('/').filter(Boolean).length
}
