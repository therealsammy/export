import { beforeEach, describe, expect, it } from 'vitest'
import { assertPublicUrl, BlockedUrlError, clearDnsCache, isPrivateIpv4, isPrivateIpv6, parsePublicUrl } from '../src/ssrf'

describe('ssrf guard', () => {
  beforeEach(() => clearDnsCache())
  it('adds https and strips the hash', () => {
    expect(parsePublicUrl('example.com/a#b').toString()).toBe('https://example.com/a')
  })
  it.each([
    'ftp://example.com', 'http://localhost', 'http://127.0.0.1', 'http://2130706433', 'http://[::1]/',
    'http://user:pw@example.com', 'http://example.com:8080', 'http://printer.local', 'http://intranet',
  ])('rejects %s', (u) => {
    expect(() => parsePublicUrl(u)).toThrow(BlockedUrlError)
  })
  it('knows private ranges', () => {
    for (const ip of ['10.0.0.1', '172.16.5.4', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0']) expect(isPrivateIpv4(ip)).toBe(true)
    expect(isPrivateIpv4('93.184.216.34')).toBe(false)
    expect(isPrivateIpv6('fd00::1')).toBe(true)
    expect(isPrivateIpv6('::ffff:10.0.0.1')).toBe(true)
    expect(isPrivateIpv6('2606:4700::1111')).toBe(false)
  })
  it('rejects names that resolve to private addresses', async () => {
    await expect(assertPublicUrl('https://sneaky.example', async () => ['10.0.0.5'])).rejects.toThrow(BlockedUrlError)
    await expect(assertPublicUrl('https://fine.example', async () => ['93.184.216.34'])).resolves.toBeInstanceOf(URL)
    await expect(assertPublicUrl('https://nothing.example', async () => [])).rejects.toThrow(/Could not find/)
  })
})
