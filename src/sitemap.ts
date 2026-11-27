/** Sitemap discovery: robots.txt hints first, then the usual addresses. */
import { decodeEntities } from './entities'

export interface ParsedSitemap {
  isIndex: boolean
  locs: string[]
}

export function parseSitemap(xml: string): ParsedSitemap {
  const isIndex = /<sitemapindex[\s>]/i.test(xml)
  const locs: string[] = []
  const re = /<(?:[a-z0-9]+:)?loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/(?:[a-z0-9]+:)?loc>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) && locs.length < 50_000) locs.push(decodeEntities(m[1]!.trim()))
  return { isIndex, locs }
}

/** Child sitemaps that probably hold pages go first; image and video sitemaps go last. */
export function rankChildSitemaps(urls: string[]): string[] {
  const score = (u: string) => (/(image|video|news|author|tag|category|attachment)/i.test(u) ? 2 : /(page|post|product|article|blog)/i.test(u) ? 0 : 1)
  return [...urls].sort((a, b) => score(a) - score(b))
}
