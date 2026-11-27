/** URL helpers shared by discovery and extraction. */

const TRACKING = /^(utm_[a-z]+|gclid|fbclid|mc_cid|mc_eid|ref|_hsenc|_hsmi)$/i
const NON_HTML = /\.(pdf|jpe?g|png|gif|webp|avif|svg|ico|zip|gz|tgz|rar|7z|mp3|mp4|mov|avi|webm|wav|ogg|css|js|mjs|json|xml|rss|atom|txt|csv|xlsx?|docx?|pptx?|woff2?|ttf|eot|dmg|exe|apk)$/i

export function bareHost(host: string): string {
  return host.toLowerCase().replace(/^www\./, '')
}

/** Same site means the same host, treating www and the bare domain as one. */
export function sameSite(a: URL, b: URL): boolean {
  return bareHost(a.hostname) === bareHost(b.hostname)
}

export function normalizePageUrl(raw: string, base?: URL): URL | null {
  let url: URL
  try {
    url = new URL(raw.trim(), base)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  url.hash = ''
  for (const key of [...url.searchParams.keys()]) if (TRACKING.test(key)) url.searchParams.delete(key)
  return url
}

export function looksLikePage(url: URL): boolean {
  return !NON_HTML.test(url.pathname)
}

/** The folder a section-scoped crawl stays inside, e.g. /blog/ for /blog/post-1. */
export function sectionPrefix(url: URL): string {
  const path = url.pathname
  if (path === '/' || path === '') return '/'
  return path.endsWith('/') ? path : path.slice(0, path.lastIndexOf('/') + 1) === '/' ? `${path}/` : path.slice(0, path.lastIndexOf('/') + 1)
}

export function inScope(url: URL, start: URL, prefix: string): boolean {
  if (!sameSite(url, start)) return false
  if (prefix === '/') return true
  return url.pathname === prefix.replace(/\/$/, '') || url.pathname.startsWith(prefix)
}
