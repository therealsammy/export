/** A small robots.txt parser following RFC 9309 (longest match wins, allow wins ties). */

interface Rule { allow: boolean; pattern: string; regex: RegExp }
interface Group { agents: string[]; rules: Rule[]; crawlDelay?: number }

export interface Robots {
  found: boolean
  sitemaps: string[]
  crawlDelay?: number
  rules: Rule[]
}

function toRegex(pattern: string): RegExp {
  const anchored = pattern.endsWith('$')
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split('*')
    .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${body}${anchored ? '$' : ''}`)
}

export function parseRobots(text: string, agent: string): Robots {
  const groups: Group[] = []
  const sitemaps: string[] = []
  let current: Group | null = null
  let lastWasAgent = false
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim()
    const idx = line.indexOf(':')
    if (idx < 1) continue
    const key = line.slice(0, idx).trim().toLowerCase()
    const value = line.slice(idx + 1).trim()
    if (key === 'sitemap') {
      if (value) sitemaps.push(value)
      continue
    }
    if (key === 'user-agent') {
      if (!lastWasAgent || !current) {
        current = { agents: [], rules: [] }
        groups.push(current)
      }
      current.agents.push(value.toLowerCase())
      lastWasAgent = true
      continue
    }
    lastWasAgent = false
    if (!current) continue
    if (key === 'allow' || key === 'disallow') {
      if (value === '') continue
      current.rules.push({ allow: key === 'allow', pattern: value, regex: toRegex(value) })
    } else if (key === 'crawl-delay') {
      const n = Number(value)
      if (Number.isFinite(n) && n >= 0) current.crawlDelay = n
    }
  }
  const token = agent.toLowerCase()
  const mine = groups.filter((g) => g.agents.some((a) => a !== '*' && token.includes(a)))
  const chosen = mine.length ? mine : groups.filter((g) => g.agents.includes('*'))
  const crawlDelay = chosen.find((g) => g.crawlDelay !== undefined)?.crawlDelay
  return { found: true, sitemaps, rules: chosen.flatMap((g) => g.rules), ...(crawlDelay !== undefined ? { crawlDelay } : {}) }
}

export const EMPTY_ROBOTS: Robots = { found: false, sitemaps: [], rules: [] }

export function isAllowed(robots: Robots, url: URL): boolean {
  const path = url.pathname + url.search
  if (path === '/robots.txt') return true
  let best: Rule | null = null
  for (const rule of robots.rules) {
    if (!rule.regex.test(path)) continue
    if (!best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow)) best = rule
  }
  return best ? best.allow : true
}
