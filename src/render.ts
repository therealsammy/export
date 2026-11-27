/**
 * Optional fallback for JavaScript-heavy pages through Cloudflare Browser Run's
 * /content endpoint. Off unless BROWSER_RUN_ACCOUNT_ID and BROWSER_RUN_TOKEN are set.
 * The free plan allows 10 browser minutes a day and one request every 10 seconds.
 */

export interface RenderEnv {
  BROWSER_RUN_ACCOUNT_ID?: string
  BROWSER_RUN_TOKEN?: string
}

export function renderAvailable(env: RenderEnv): boolean {
  return Boolean(env.BROWSER_RUN_ACCOUNT_ID && env.BROWSER_RUN_TOKEN)
}

export class RenderProblem extends Error {
  constructor(message: string, readonly retryAfter?: number) {
    super(message)
  }
}

export async function renderHtml(env: RenderEnv, url: URL, userAgent: string): Promise<string> {
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${env.BROWSER_RUN_ACCOUNT_ID}/browser-run/content`
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.BROWSER_RUN_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      url: url.toString(),
      userAgent,
      gotoOptions: { waitUntil: 'networkidle2', timeout: 30_000 },
      rejectResourceTypes: ['image', 'media', 'font'],
    }),
    signal: AbortSignal.timeout(45_000),
  })
  if (res.status === 429) throw new RenderProblem('The browser is catching its breath (free plan limit).', 10)
  const body = (await res.json().catch(() => null)) as { success?: boolean; result?: string } | null
  if (!res.ok || !body?.success || typeof body.result !== 'string') throw new RenderProblem(`Browser rendering failed (${res.status}).`)
  return body.result
}
