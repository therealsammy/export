/** Blocks URLs that could reach private networks or non-web services. */

export class BlockedUrlError extends Error {}

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.lan', '.home.arpa', '.corp']

function ipv4Parts(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!m) return null
  const parts = m.slice(1).map(Number)
  return parts.every((p) => p <= 255) ? parts : null
}

export function isPrivateIpv4(ip: string): boolean {
  const p = ipv4Parts(ip)
  if (!p) return false
  const [a, b] = p as [number, number, number, number]
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19))
  )
}

export function isPrivateIpv6(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^\[|\]$/g, '')
  if (v === '::' || v === '::1') return true
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v)
  if (mapped) return isPrivateIpv4(mapped[1]!)
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v) || v.startsWith('64:ff9b:') || v.startsWith('2001:db8')
}

/** Parses and checks a user-supplied URL without touching the network. */
export function parsePublicUrl(input: string): URL {
  let raw = input.trim()
  if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) raw = `https://${raw}`
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new BlockedUrlError('That does not look like a web address.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new BlockedUrlError('Only http and https addresses, please.')
  if (url.username || url.password) throw new BlockedUrlError('Addresses with a username or password are off limits.')
  if (url.port && url.port !== '80' && url.port !== '443') throw new BlockedUrlError('Only the standard web ports (80 and 443).')
  const host = url.hostname.toLowerCase()
  if (host.startsWith('[')) throw new BlockedUrlError('Raw IP addresses are off limits. Use the domain name.')
  if (ipv4Parts(host)) throw new BlockedUrlError('Raw IP addresses are off limits. Use the domain name.')
  if (!host.includes('.') || host === 'localhost' || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new BlockedUrlError('That address points somewhere private.')
  }
  url.hash = ''
  return url
}

type Resolver = (host: string) => Promise<string[]>

const dnsCache = new Map<string, { ok: boolean; at: number }>()
const DNS_TTL_MS = 5 * 60_000

/** Resolves via DNS over HTTPS so names that point at private addresses get caught. */
export const dohResolve: Resolver = async (host) => {
  const out: string[] = []
  for (const type of ['A', 'AAAA']) {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, {
      headers: { accept: 'application/dns-json' },
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) continue
    const body = (await res.json()) as { Answer?: { type: number; data: string }[] }
    for (const a of body.Answer ?? []) if (a.type === 1 || a.type === 28) out.push(a.data)
  }
  return out
}

/** Full check: syntax, then DNS. Results are cached per isolate for five minutes. */
export async function assertPublicUrl(input: string | URL, resolve: Resolver = dohResolve): Promise<URL> {
  const url = parsePublicUrl(String(input))
  const host = url.hostname.toLowerCase()
  const hit = dnsCache.get(host)
  if (hit && Date.now() - hit.at < DNS_TTL_MS) {
    if (!hit.ok) throw new BlockedUrlError('That address points somewhere private.')
    return url
  }
  let ips: string[]
  try {
    ips = await resolve(host)
  } catch {
    throw new BlockedUrlError(`Could not look up ${host} right now. Try again in a moment.`)
  }
  if (ips.length === 0) throw new BlockedUrlError(`Could not find ${host}. Check the spelling?`)
  const ok = !ips.some((ip) => (ip.includes(':') ? isPrivateIpv6(ip) : isPrivateIpv4(ip)))
  dnsCache.set(host, { ok, at: Date.now() })
  if (!ok) throw new BlockedUrlError('That address points somewhere private.')
  return url
}

export function clearDnsCache(): void {
  dnsCache.clear()
}
