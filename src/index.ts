/** Lift: paste a URL, get every page's words back as Markdown. */
import { discover, loadRobots } from './discover'
import { extractPage } from './extract'
import { FetchProblem, guardedFetch, userAgent } from './fetcher'
import { allow, type RateLimiter } from './ratelimit'
import { renderAvailable, renderHtml, RenderProblem, type RenderEnv } from './render'
import { isAllowed } from './robots'
import { BlockedUrlError, parsePublicUrl, assertPublicUrl } from './ssrf'
import { inScope, looksLikePage, normalizePageUrl, sameSite } from './urls'
import { ssoUser, withSso, type SsoEnv } from './sso'

export interface Env extends RenderEnv, SsoEnv {
  ASSETS: Fetcher
  BOT_INFO_URL: string
  RL_CLIENT?: RateLimiter
  RL_TARGET?: RateLimiter
}

const MAX_PAGES = 200
const MIN_DELAY_MS = 1000
const MAX_LINKS = 400

class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly code: string, readonly retryAfter?: number) {
    super(message)
  }
}

function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extra,
    },
  })
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST for this one.', 'method')
  if (!(request.headers.get('content-type') ?? '').includes('application/json')) throw new HttpError(415, 'Send JSON, please.', 'content-type')
  const text = await request.text()
  if (text.length > 8 * 1024) throw new HttpError(413, 'That request is a bit much.', 'too-big')
  try {
    const body = JSON.parse(text) as unknown
    if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>
  } catch { /* fall through */ }
  throw new HttpError(400, 'That JSON did not parse.', 'bad-json')
}

function str(body: Record<string, unknown>, key: string): string {
  const v = body[key]
  if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, `Missing "${key}".`, 'bad-input')
  return v
}

async function guardClient(env: Env, request: Request, cost: string): Promise<void> {
  const ip = ssoUser(request) ?? request.headers.get('cf-connecting-ip') ?? 'local'
  if (!(await allow(env.RL_CLIENT, `client:${ip}`, 120, 60_000))) {
    throw new HttpError(429, `Easy there. Too many ${cost} requests from you this minute.`, 'rate-client', 20)
  }
}

async function guardTarget(env: Env, host: string): Promise<void> {
  if (!(await allow(env.RL_TARGET, `target:${host}`, 10, 10_000))) {
    throw new HttpError(429, `Giving ${host} a breather. Lift keeps to about one page a second per site.`, 'rate-target', 5)
  }
}

async function handleDiscover(request: Request, env: Env): Promise<Response> {
  await guardClient(env, request, 'discovery')
  const body = await readBody(request)
  const url = await assertPublicUrl(str(body, 'url'))
  await guardTarget(env, url.hostname)
  const cap = Math.min(MAX_PAGES, Math.max(1, Math.floor(Number(body.cap) || 50)))
  const result = await discover(url, { infoUrl: env.BOT_INFO_URL, cap, wholeSite: body.wholeSite === true })
  return json(result)
}

async function handlePage(request: Request, env: Env): Promise<Response> {
  await guardClient(env, request, 'page')
  const body = await readBody(request)
  const start = parsePublicUrl(str(body, 'start'))
  const scope = typeof body.scope === 'string' && body.scope.startsWith('/') ? body.scope : '/'
  const url = await assertPublicUrl(str(body, 'url'))
  if (!sameSite(url, start)) throw new HttpError(403, 'Lift only reads pages on the site you started from.', 'offsite')

  const robots = await loadRobots(url.origin, env.BOT_INFO_URL)
  if (!isAllowed(robots, url)) return json({ url: url.toString(), status: 'skipped', reason: 'robots.txt asks bots to stay out of this page.' })
  await guardTarget(env, url.hostname)

  const fetched = await guardedFetch(url, {
    infoUrl: env.BOT_INFO_URL,
    accept: 'text/html,application/xhtml+xml',
    maxBytes: 4 * 1024 * 1024,
    stayOnSite: true,
  })
  if (fetched.status >= 400) return json({ url: url.toString(), status: 'failed', reason: `The site answered ${fetched.status}.` })
  if (!/html|xml/i.test(fetched.contentType)) return json({ url: url.toString(), status: 'skipped', reason: 'Not an HTML page.' })

  const opts = { includeChrome: body.includeChrome === true, images: body.images !== false }
  let page = await extractPage(fetched.body, fetched.url, opts)
  let rendered = false
  let renderNote: string | null = null
  if (page.jsHeavy && body.render === true) {
    if (!renderAvailable(env)) renderNote = 'Looks JavaScript-heavy, and browser rendering is not switched on.'
    else {
      try {
        const html = await renderHtml(env, fetched.url, userAgent(env.BOT_INFO_URL))
        const again = await extractPage(html, fetched.url, opts)
        if (again.wordCount > page.wordCount) {
          page = again
          rendered = true
        }
      } catch (e) {
        if (!(e instanceof RenderProblem)) throw e
        renderNote = e.message
      }
    }
  }

  const startUrl = new URL(start)
  const links: string[] = []
  const seen = new Set<string>()
  for (const raw of page.links) {
    const link = normalizePageUrl(raw)
    if (!link || !looksLikePage(link) || !inScope(link, startUrl, scope)) continue
    link.protocol = fetched.url.protocol
    link.host = fetched.url.host
    const key = link.toString()
    if (seen.has(key) || !isAllowed(robots, link)) continue
    seen.add(key)
    links.push(key)
    if (links.length >= MAX_LINKS) break
  }

  return json({
    url: url.toString(),
    finalUrl: fetched.url.toString(),
    status: 'ok',
    httpStatus: fetched.status,
    title: page.title,
    description: page.description,
    canonical: page.canonical,
    lang: page.lang,
    noindex: page.noindex,
    wordCount: page.wordCount,
    headings: page.headings,
    images: page.images.slice(0, 300),
    markdown: page.markdown,
    copy: page.copy,
    region: page.region,
    jsHeavy: page.jsHeavy && !rendered,
    rendered,
    renderNote,
    links,
    crawlDelay: robots.crawlDelay ?? null,
  })
}

function handleConfig(env: Env): Response {
  return json({ renderAvailable: renderAvailable(env), maxPages: MAX_PAGES, minDelayMs: MIN_DELAY_MS })
}

function toError(e: unknown): Response {
  if (e instanceof HttpError) {
    return json({ error: e.message, code: e.code }, e.status, e.retryAfter ? { 'retry-after': String(e.retryAfter) } : {})
  }
  if (e instanceof BlockedUrlError) return json({ error: e.message, code: 'blocked' }, 400)
  if (e instanceof FetchProblem) return json({ error: e.message, code: e.code }, e.code === 'blocked' ? 400 : 502)
  console.error('unexpected', e instanceof Error ? e.stack : e)
  return json({ error: 'Something broke on our side. Try again in a moment.', code: 'internal' }, 500)
}

export const app = {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url)
    try {
      if (pathname === '/api/config') return handleConfig(env)
      if (pathname === '/api/discover') return await handleDiscover(request, env)
      if (pathname === '/api/page') return await handlePage(request, env)
      if (pathname.startsWith('/api/')) throw new HttpError(404, 'No such endpoint.', 'not-found')
    } catch (e) {
      return toError(e)
    }
    return env.ASSETS.fetch(request)
  },
} satisfies ExportedHandler<Env>

/** Every request needs a Lattice sign-in, except the paths listed here (see src/sso.ts). */
export default withSso({ tool: 'lift', publicPaths: ['/bot', '/robots.txt', '/favicon.svg', '/fonts/'] }, app)
