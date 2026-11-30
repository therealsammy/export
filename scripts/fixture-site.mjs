// Generated fixture data for screenshots and UI tests. No real site content.
const host = 'fieldnotes.example'
const pages = [
  ['/', 'Field Notes Coffee: small-batch roasting in Lagos', 'Small-batch coffee, roasted on Tuesdays and delivered by Friday.', 412, 3, 0],
  ['/about', 'About us | Field Notes Coffee', 'Two roasters, one very loud machine, and a lot of opinions about water.', 688, 4, 1],
  ['/menu', 'Menu | Field Notes Coffee', '', 356, 6, 2],
  ['/subscriptions', 'Coffee subscriptions | Field Notes Coffee', 'Pick a roast, pick a rhythm, and let the beans come to you.', 904, 2, 0],
  ['/blog/', 'Journal | Field Notes Coffee', 'Notes from the roastery.', 240, 5, 0],
  ['/blog/why-we-roast-light', 'Why we roast light | Field Notes Coffee', 'Light roasts taste more like where they came from. Here is the longer answer.', 1532, 3, 1],
  ['/wholesale', 'Wholesale | Field Notes Coffee', 'Beans for cafes, offices and the very committed.', 521, 1, 0],
  ['/account/orders', '', '', 0, 0, 0],
  ['/contact', 'Contact | Field Notes Coffee', 'Say hello. We answer emails faster than we roast.', 188, 0, 0],
]

const body = (title) => `# ${title.split(' | ')[0]}

We roast in small batches every Tuesday, so the beans you get are never more than a week old. That is the whole trick, really.

## What makes it different

- **Single origin, always.** Every bag names the farm and the altitude.
- **Roasted light.** You taste the fruit, not the fire.
- **Delivered fast.** Lagos by Friday, the rest of the country by Monday.

![Freshly roasted beans cooling on a tray](https://${host}/img/cooling-tray.jpg)

## Brewing guide

| Method | Grind | Ratio |
| --- | --- | --- |
| Pour over | Medium fine | 1:16 |
| French press | Coarse | 1:15 |
| Espresso | Fine | 1:2 |

> "Water matters more than people think." Our head roaster, every single day.

Questions? [Send us a note](https://${host}/contact) and we will get back to you.
`

const copyRows = (title, imgs, missing) => {
  const h1 = title.split(' | ')[0]
  const s2 = 'What makes it different'
  const s3 = 'Brewing guide'
  return [
    { section: h1, element: 'H1', text: h1 },
    { section: h1, element: 'Paragraph', text: 'We roast in small batches every Tuesday, so the beans you get are never more than a week old. That is the whole trick, really.' },
    { section: h1, element: 'Button', text: 'Shop this week\'s roast', link: `https://${host}/shop` },
    { section: s2, element: 'H2', text: s2 },
    { section: s2, element: 'List item', text: 'Single origin, always. Every bag names the farm and the altitude.' },
    { section: s2, element: 'List item', text: 'Roasted light. You taste the fruit, not the fire.' },
    { section: s2, element: 'List item', text: 'Delivered fast. Lagos by Friday, the rest of the country by Monday.' },
    ...Array.from({ length: imgs }, (_, i) => ({ section: s2, element: 'Image alt', text: i < imgs - missing ? 'Freshly roasted beans cooling on a tray' : '', link: `https://${host}/img/${i}.jpg` })),
    { section: s3, element: 'H2', text: s3 },
    { section: s3, element: 'Table header', text: 'Method' },
    { section: s3, element: 'Table cell', text: 'Pour over' },
    { section: s3, element: 'Quote', text: '"Water matters more than people think." Our head roaster, every single day.' },
    { section: s3, element: 'Paragraph', text: 'Questions? Send us a note and we will get back to you.', link: `https://${host}/contact` },
    { section: s3, element: 'Button', text: 'Send us a note', link: `https://${host}/contact` },
  ]
}

export function fixture(path) {
  return pages.find((p) => p[0] === path)
}

export function discovery() {
  return {
    start: `https://${host}/`, host, scope: '/', source: 'sitemap', totalFound: pages.length,
    pages: pages.map((p) => `https://${host}${p[0]}`), blockedByRobots: 2, sitemaps: [`https://${host}/sitemap.xml`],
    robots: { found: true, crawlDelay: null }, startAllowed: true,
  }
}

export function page(url) {
  const path = new URL(url).pathname
  const p = fixture(path)
  if (!p) return { status: 'failed', url, reason: 'The site answered 404.' }
  if (path.startsWith('/account')) return { status: 'skipped', url, reason: 'robots.txt asks bots to stay out of this page.' }
  const [, title, description, words, imgs, missing] = p
  return {
    status: 'ok', url, finalUrl: url, httpStatus: 200, title, description, canonical: url, lang: 'en', noindex: false,
    wordCount: words, headings: [{ level: 1, text: title }, { level: 2, text: 'What makes it different' }, { level: 2, text: 'Brewing guide' }],
    images: Array.from({ length: imgs }, (_, i) => ({ src: `https://${host}/img/${i}.jpg`, alt: i < imgs - missing ? 'Coffee beans' : '' })),
    markdown: body(title || 'Untitled'), copy: copyRows(title || 'Untitled', imgs, missing), region: 'main', jsHeavy: false, rendered: false, renderNote: null, links: [], crawlDelay: null,
  }
}
