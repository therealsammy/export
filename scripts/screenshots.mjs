// Visual review captures. Run `pnpm dev` first (or set BASE_URL), then `pnpm screenshots`.
import { createRequire } from 'node:module'
import { discovery, page as fixturePage } from './fixture-site.mjs'

// Playwright is resolved from wherever it is installed (global is fine), so the repo does not pin a browser build.
const { chromium } = createRequire(import.meta.url)('playwright')
const BASE = process.env.BASE_URL ?? 'http://localhost:8787'
const OUT = 'docs/screenshots'
const scale = Number(process.env.SCALE ?? 1)

async function mock(page) {
  await page.route('**/api/config', (r) => r.fulfill({ json: { renderAvailable: false, maxPages: 200, minDelayMs: 1000 } }))
  await page.route('**/api/discover', async (r) => {
    await new Promise((res) => setTimeout(res, 600))
    await r.fulfill({ json: discovery() })
  })
  await page.route('**/api/page', async (r) => {
    const { url } = r.request().postDataJSON()
    await r.fulfill({ json: fixturePage(url) })
  })
}

const browser = await chromium.launch()
for (const theme of ['dark', 'light']) {
  for (const [label, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: scale, colorScheme: theme })
    const page = await ctx.newPage()
    await mock(page)
    await page.goto(`${BASE}/`)
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: `${OUT}/${theme}-${label}-1-home.png`, fullPage: true })
    await page.fill('#url', 'fieldnotes.example')
    await page.click('[data-go]')
    await page.waitForTimeout(3200)
    await page.screenshot({ path: `${OUT}/${theme}-${label}-2-running.png`, fullPage: true })
    await page.waitForFunction(() => document.querySelector('[data-run-title]')?.textContent === 'Done', null, { timeout: 30_000 })
    await page.click('.page-row >> nth=2')
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${OUT}/${theme}-${label}-3-done.png`, fullPage: true })
    await page.click('.view-tab >> text=Markdown')
    await page.click('.format:has(input[value="md-zip"])')
    await page.click('.page-pick >> nth=1')
    await page.waitForTimeout(200)
    await page.screenshot({ path: `${OUT}/${theme}-${label}-3b-markdown.png`, fullPage: true })
    if (label === 'desktop') {
      await page.goto(`${BASE}/bot`)
      await page.screenshot({ path: `${OUT}/${theme}-${label}-4-bot.png`, fullPage: true })
      await page.goto(`${BASE}/nope`)
      await page.screenshot({ path: `${OUT}/${theme}-${label}-5-404.png`, fullPage: true })
    }
    await ctx.close()
  }
}
await browser.close()
console.log('screenshots written to', OUT)
