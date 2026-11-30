import { describe, expect, it } from 'vitest'
import { extractPage } from '../src/extract'

const base = new URL('https://example.com/')
const copy = async (html: string, opts = {}) => (await extractPage(html, base, opts)).copy

describe('copy rows', () => {
  it('tags each piece of copy with its element and section', async () => {
    const rows = await copy(`<main>
      <h1>Coffee, <em>roasted</em> Tuesday</h1><p>Small batches.<p>Delivered fast.
      <a class="btn btn-primary" href="/shop">Shop beans</a>
      <section><h2>Why light</h2><ul><li>Fruit<li>Not <a href="/fire">fire</a></ul>
      <img src="/tray.jpg" alt="Beans cooling"><img src="/x.jpg">
      <div>Loose words here</div><button type="button"><span>Subscribe</span></button>
      <form><label for="e">Email</label><input id="e" placeholder="you@example.com"><input type="submit" value="Join"></form>
      </section></main>`)
    expect(rows.map((r) => [r.section, r.element, r.text])).toEqual([
      ['Coffee, roasted Tuesday', 'H1', 'Coffee, roasted Tuesday'],
      ['Coffee, roasted Tuesday', 'Paragraph', 'Small batches.'],
      ['Coffee, roasted Tuesday', 'Paragraph', 'Delivered fast.'],
      ['Coffee, roasted Tuesday', 'Button', 'Shop beans'],
      ['Why light', 'H2', 'Why light'],
      ['Why light', 'List item', 'Fruit'],
      ['Why light', 'List item', 'Not fire'],
      ['Why light', 'Image alt', 'Beans cooling'],
      ['Why light', 'Image alt', ''],
      ['Why light', 'Text', 'Loose words here'],
      ['Why light', 'Button', 'Subscribe'],
      ['Form', 'Form label', 'Email'],
      ['Form', 'Placeholder', 'you@example.com'],
      ['Form', 'Button', 'Join'],
    ])
    expect(rows[3]!.link).toBe('https://example.com/shop')
    expect(rows[6]!.link).toBe('https://example.com/fire')
    expect(rows[7]!.link).toBe('https://example.com/tray.jpg')
  })

  it('labels kept chrome by landmark and skips hidden or scripted text', async () => {
    const rows = await copy(`<body><header class="site-header"><nav><a href="/a">About</a></nav></header>
      <h1>Hello</h1><p hidden>Secret</p><script>var x = "no"</script><p>Body words</p>
      <footer><p>© 2026 Field Notes</p></footer></body>`, { includeChrome: true })
    expect(rows.map((r) => [r.section, r.element, r.text])).toEqual([
      ['Navigation', 'Link', 'About'],
      ['Hello', 'H1', 'Hello'],
      ['Hello', 'Paragraph', 'Body words'],
      ['Footer', 'Paragraph', '© 2026 Field Notes'],
    ])
  })

  it('splits nested blocks and keeps card links on their children', async () => {
    const rows = await copy(`<main><a href="/post" class="card"><h3>Post title</h3><p>Teaser</p></a><li>Lead <p>Inner</p> tail</li></main>`)
    expect(rows.map((r) => [r.element, r.text, r.link ?? ''])).toEqual([
      ['H3', 'Post title', 'https://example.com/post'],
      ['Paragraph', 'Teaser', 'https://example.com/post'],
      ['List item', 'Lead', ''],
      ['Paragraph', 'Inner', ''],
      ['List item', 'tail', ''],
    ])
  })
})
