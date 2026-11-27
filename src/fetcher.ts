/** Polite, guarded fetching: SSRF checks on every hop, size and time caps. */
import { assertPublicUrl, BlockedUrlError } from './ssrf'
import { sameSite } from './urls'

export const USER_AGENT_TOKEN = 'LiftBot'

export function userAgent(infoUrl: string): string {
  return `Mozilla/5.0 (compatible; ${USER_AGENT_TOKEN}/1.0; +${infoUrl})`
}

export interface FetchedText {
  url: URL
  status: number
  contentType: string
  body: string
}

export interface GuardedFetchOptions {
  infoUrl: string
  accept: string
  maxBytes: number
  timeoutMs?: number
  /** Refuse redirects that leave the starting site. */
  stayOnSite?: boolean
  check?: (url: URL) => Promise<URL>
}

export class FetchProblem extends Error {
  constructor(message: string, readonly code: 'blocked' | 'offsite' | 'too-big' | 'not-html' | 'network' | 'redirects') {
    super(message)
  }
}

async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length') ?? '0')
  if (declared > maxBytes) throw new FetchProblem('That page is too big to lift.', 'too-big')
  if (!res.body) return new Uint8Array()
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      throw new FetchProblem('That page is too big to lift.', 'too-big')
    }
    chunks.push(value)
  }
  const out = new Uint8Array(size)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

export function decodeBody(bytes: Uint8Array, contentType: string): string {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1]
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

async function gunzip(bytes: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return readCapped(new Response(stream), maxBytes)
}

export async function guardedFetch(start: URL, opts: GuardedFetchOptions): Promise<FetchedText> {
  const check = opts.check ?? ((u: URL) => assertPublicUrl(u))
  let url = start
  for (let hop = 0; hop < 6; hop++) {
    try {
      url = await check(url)
    } catch (e) {
      if (e instanceof BlockedUrlError) throw new FetchProblem(e.message, 'blocked')
      throw e
    }
    let res: Response
    try {
      res = await fetch(url.toString(), {
        redirect: 'manual',
        headers: { 'user-agent': userAgent(opts.infoUrl), accept: opts.accept, 'accept-language': 'en;q=0.9, *;q=0.5' },
        signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
      })
    } catch {
      throw new FetchProblem('The site did not answer in time.', 'network')
    }
    if (res.status >= 300 && res.status < 400 && res.headers.has('location')) {
      const next = new URL(res.headers.get('location')!, url)
      await res.body?.cancel()
      if (opts.stayOnSite && !sameSite(next, start)) throw new FetchProblem(`Redirects off-site to ${next.hostname}.`, 'offsite')
      url = next
      continue
    }
    const contentType = res.headers.get('content-type') ?? ''
    let bytes = await readCapped(res, opts.maxBytes)
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = await gunzip(bytes, opts.maxBytes * 4)
    return { url, status: res.status, contentType, body: decodeBody(bytes, contentType) }
  }
  throw new FetchProblem('Too many redirects.', 'redirects')
}
