import { describe, expect, it } from 'vitest'
import { extractPage, countWords } from '../src/extract'

const base = new URL('https://example.com/blog/post')
const md = async (html: string, opts = {}) => (await extractPage(html, base, opts)).markdown

describe('extractPage', () => {
  it('reads meta and keeps main content only', async () => {
    const page = await extractPage(
      `<!doctype html><html lang="en"><head><title>Hello &amp; welcome</title>
       <meta name="description" content="A page about &quot;things&quot;"><link rel="canonical" href="/blog/post/"></head>
       <body><nav><a href="/about">About</a></nav><main><h1>Big title</h1><p>Some <strong>bold</strong> and <em>soft</em> words.</p></main>
       <footer>Footer text</footer></body></html>`,
      base,
    )
    expect(page.title).toBe('Hello & welcome')
    expect(page.description).toBe('A page about "things"')
    expect(page.canonical).toBe('https://example.com/blog/post/')
    expect(page.lang).toBe('en')
    expect(page.markdown).toBe('# Big title\n\nSome **bold** and _soft_ words.\n')
    expect(page.links).toContain('https://example.com/about')
    expect(page.region).toBe('main')
  })

  it('handles lists, nesting and implicit closes', async () => {
    const out = await md(`<main><ul><li>One<li>Two<ul><li>Two point five</li></ul></li></ul><ol><li>First</li><li>Second</li></ol><p>After<p>Again</main>`)
    expect(out).toBe('- One\n- Two\n  - Two point five\n\n1. First\n2. Second\n\nAfter\n\nAgain\n')
  })

  it('turns links, images, code and quotes into Markdown', async () => {
    const out = await md(`<main><p>See <a href="/docs">the docs</a> and <a href="javascript:void(0)">nothing</a>.</p>
      <img src="/a.png" alt="A cat"><blockquote><p>Quoted line</p></blockquote><pre><code>const x = 1
const y = 2</code></pre><p>Use <code>npm i</code></p></main>`)
    expect(out).toContain('See [the docs](https://example.com/docs) and nothing.')
    expect(out).toContain('![A cat](https://example.com/a.png)')
    expect(out).toContain('> Quoted line')
    expect(out).toContain('```\nconst x = 1\nconst y = 2\n```')
    expect(out).toContain('Use `npm i`')
  })

  it('renders tables', async () => {
    const out = await md(`<main><table><tr><th>Plan</th><th>Price</th></tr><tr><td>Free</td><td>$0 | ever</td></tr></table></main>`)
    expect(out).toBe('| Plan | Price |\n| --- | --- |\n| Free | $0 \\| ever |\n')
  })

  it('skips scripts, hidden things and cookie banners in body mode', async () => {
    const out = await md(`<body><header class="site-header">Logo</header><div class="cookie-banner">We use cookies</div>
      <h1>Title</h1><script>var a = "<p>no</p>"</script><p hidden>secret</p><p aria-hidden="true">icon</p><p>Visible</p><footer>Foot</footer></body>`)
    expect(out).toBe('# Title\n\nVisible\n')
  })

  it('keeps chrome when asked', async () => {
    const out = await md(`<body><nav>Menu</nav><p>Body</p><footer>Foot</footer></body>`, { includeChrome: true })
    expect(out).toBe('Menu\n\nBody\n\nFoot\n')
  })

  it('falls back to the body when <main> is nearly empty', async () => {
    const words = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ')
    const page = await extractPage(`<body><main><p>Tiny</p></main><div><p>${words}</p></div></body>`, base)
    expect(page.region).toBe('body')
    expect(page.wordCount).toBeGreaterThan(60)
  })

  it('flags JavaScript-heavy shells', async () => {
    const page = await extractPage(`<body><div id="root"></div><script src="/app.js"></script></body>`, base)
    expect(page.jsHeavy).toBe(true)
  })

  it('decodes entities and escapes Markdown-looking starts', async () => {
    const out = await md(`<main><p>1. Not a list &mdash; really &#169; &#x263A;</p><p>Caf&eacute;</p></main>`)
    expect(out).toBe('\\1. Not a list — really © ☺\n\nCafé\n')
  })

  it('collects image alts, including missing ones', async () => {
    const page = await extractPage(`<main><img src="a.jpg" alt="Alpha"><img data-src="b.jpg"><img src="data:image/png;base64,xx"></main>`, base)
    expect(page.images).toEqual([
      { src: 'https://example.com/blog/a.jpg', alt: 'Alpha' },
      { src: 'https://example.com/blog/b.jpg', alt: '' },
    ])
  })

  it('counts words without counting URLs', () => {
    expect(countWords('# Hi there\n\n[a link](https://x.com/long/path) ![img](y.png)')).toBe(4)
  })
})
