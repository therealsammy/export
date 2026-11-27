/**
 * Two layers: Cloudflare's rate limiting binding when it is configured, and a
 * per-isolate sliding window that always runs (approximate, but free).
 */

export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>
}

const windows = new Map<string, number[]>()

export function localLimit(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  const hits = (windows.get(key) ?? []).filter((t) => now - t < windowMs)
  if (hits.length >= max) {
    windows.set(key, hits)
    return false
  }
  hits.push(now)
  windows.set(key, hits)
  if (windows.size > 5000) windows.clear()
  return true
}

export function resetLocalLimits(): void {
  windows.clear()
}

export async function allow(binding: RateLimiter | undefined, key: string, max: number, windowMs: number): Promise<boolean> {
  if (!localLimit(key, max, windowMs)) return false
  if (!binding) return true
  try {
    return (await binding.limit({ key })).success
  } catch {
    return true
  }
}
