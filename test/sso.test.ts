import { createExecutionContext, env } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'
import worker from '../src/index'

// The Lattice sign-in gate (src/sso.ts, tested in full in therealsammy/lattice test/sso.test.ts).
const ORIGIN = 'https://export.codewithsammy.com'
const LOGIN = 'https://lattice.codewithsammy.com/sso/start'
let publicKey = ''

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
  publicKey = JSON.stringify(await crypto.subtle.exportKey('jwk', pair.publicKey))
})

function call(path: string, init: RequestInit = {}, configured = true): Promise<Response> {
  const e = { ...env, SSO_LOGIN_URL: configured ? LOGIN : '', SSO_PUBLIC_KEY: configured ? publicKey : '' }
  const req = new Request(`${ORIGIN}${path}`, init) as Request<unknown, IncomingRequestCfProperties>
  return worker.fetch!(req, e as never, createExecutionContext()) as Promise<Response>
}

describe('sign-in gate', () => {
  it('refuses to serve until single sign-on is configured', async () => {
    expect((await call('/', {}, false)).status).toBe(503)
  })

  it('sends signed-out visitors to Lattice and back', async () => {
    const res = await call('/', { headers: { accept: 'text/html', 'sec-fetch-dest': 'document' } })
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`${LOGIN}?return=${encodeURIComponent(`${ORIGIN}/`)}`)
  })

  it('answers signed-out API calls with 401', async () => {
    const res = await call('/api/anything', { method: 'POST' })
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ code: 'signin' })
  })

  it('keeps robots.txt public', async () => {
    const res = await call('/robots.txt')
    expect([401, 302, 503]).not.toContain(res.status)
  })
})
