/**
 * Collects a page's copy as rows for a copy-editing sheet: one row per heading,
 * paragraph, list item, button, link, caption or image alt, each tagged with
 * the section it sits in. Fed the same open/close/text events as the Markdown
 * builder, so it sees exactly the region and options the Markdown does.
 */

export interface CopyRow {
  /** The section the copy sits in: the latest H1/H2, or a landmark such as Header or Footer. */
  section: string
  /** What kind of element it is: H1 to H6, Paragraph, Button, Link, Image alt and so on. */
  element: string
  text: string
  /** Where a link or button goes, or an image's source. */
  link?: string
}

interface Open { tag: string; element: string; text: string; link?: string }

const MAX_ROWS = 2000
const MAX_SECTION = 70

const BLOCKS: Record<string, string> = {
  h1: 'H1', h2: 'H2', h3: 'H3', h4: 'H4', h5: 'H5', h6: 'H6',
  p: 'Paragraph', li: 'List item', blockquote: 'Quote', figcaption: 'Caption', caption: 'Caption',
  td: 'Table cell', th: 'Table header', dt: 'Term', dd: 'Definition', summary: 'Accordion title',
  label: 'Form label', legend: 'Form label', button: 'Button', pre: 'Code',
}
const LANDMARKS: Record<string, string> = { header: 'Header', nav: 'Navigation', footer: 'Footer', aside: 'Sidebar', form: 'Form' }
const INLINE = new Set(['a', 'span', 'strong', 'b', 'em', 'i', 'u', 's', 'small', 'mark', 'code', 'sup', 'sub', 'abbr', 'cite', 'q', 'time', 'data', 'kbd', 'var', 'dfn', 'bdi', 'bdo', 'ins', 'del', 'font', 'wbr', 'br', 'img', 'picture', 'source', 'input'])
const BUTTON_HINT = /(^|[\s_-])(btn|button|cta)([\s_-]|$)/i
const HAS_WORD = /[\p{L}\p{N}]/u

function clean(text: string): string {
  return text.replace(/[\s ]+/g, ' ').trim()
}

export class CopyCollector {
  readonly rows: CopyRow[] = []
  private open: Open[] = []
  private loose = ''
  private landmarks: string[] = []
  private heading = 'Intro'

  constructor(private readonly base: URL) {}

  start(tag: string, attr: (name: string) => string | null): void {
    if (tag === 'img') return this.image(attr)
    if (tag === 'input') return this.input(attr)
    if (tag === 'br') return this.text(' ')
    const top = this.open.at(-1)

    // Links inside a block are part of its sentence, unless they are styled as buttons.
    if (tag === 'a' && top && this.linkKind(attr) === 'Link') {
      top.link ??= this.href(attr('href'))
      return
    }
    if (INLINE.has(tag) && tag !== 'a') return

    // A new block ends an unclosed <p>, and a new <li> ends the last one, as browsers do.
    if (top?.tag === 'p' && tag !== 'a') this.end('p')
    if (tag === 'li' && this.open.at(-1)?.tag === 'li') this.end('li')
    this.flushLoose()

    if (LANDMARKS[tag]) this.landmarks.push(tag)
    const element = tag === 'a' ? this.linkKind(attr) : BLOCKS[tag]
    if (!element && attr('role') !== 'button') return
    const parent = this.open.at(-1)
    if (parent) this.emit(parent)
    const link = tag === 'a' ? this.href(attr('href')) : parent?.link
    this.open.push({ tag, element: element ?? 'Button', text: '', ...(link ? { link } : {}) })
  }

  end(tag: string): void {
    if (INLINE.has(tag) && tag !== 'a') return
    const idx = this.open.map((o) => o.tag).lastIndexOf(tag)
    if (idx === -1) {
      if (tag !== 'a') this.flushLoose()
    } else {
      while (this.open.length > idx) this.emit(this.open.pop()!)
    }
    if (LANDMARKS[tag]) {
      const at = this.landmarks.lastIndexOf(tag)
      if (at !== -1) this.landmarks.splice(at, 1)
    }
  }

  text(chunk: string): void {
    const top = this.open.at(-1)
    if (top) top.text += chunk
    else this.loose += chunk
  }

  finish(): CopyRow[] {
    while (this.open.length) this.emit(this.open.pop()!)
    this.flushLoose()
    return this.rows
  }

  private section(): string {
    const landmark = this.landmarks.at(-1)
    return landmark ? LANDMARKS[landmark]! : this.heading
  }

  private push(element: string, raw: string, link?: string): void {
    const text = clean(raw)
    if (!HAS_WORD.test(text) || this.rows.length >= MAX_ROWS) return
    if (/^H[12]$/.test(element) && this.landmarks.length === 0) {
      this.heading = text.length > MAX_SECTION ? `${text.slice(0, MAX_SECTION - 1).trimEnd()}…` : text
    }
    this.rows.push({ section: this.section(), element, text, ...(link ? { link } : {}) })
  }

  private emit(o: Open): void {
    this.push(o.element, o.text, o.link)
    o.text = ''
  }

  private flushLoose(): void {
    const text = this.loose
    this.loose = ''
    this.push('Text', text)
  }

  private linkKind(attr: (name: string) => string | null): string {
    return attr('role') === 'button' || BUTTON_HINT.test(attr('class') ?? '') ? 'Button' : 'Link'
  }

  private href(raw: string | null): string | undefined {
    const h = raw?.trim()
    if (!h || h.startsWith('#') || /^(javascript|data|vbscript):/i.test(h)) return undefined
    try {
      return new URL(h, this.base).toString()
    } catch {
      return undefined
    }
  }

  private image(attr: (name: string) => string | null): void {
    const raw = attr('src') ?? attr('data-src') ?? attr('data-lazy-src') ?? attr('srcset')?.split(/\s+/)[0] ?? null
    if (!raw || raw.startsWith('data:') || attr('width') === '1' || attr('height') === '1') return
    const alt = clean(attr('alt') ?? '')
    let src: string
    try {
      src = new URL(raw, this.base).toString()
    } catch {
      return
    }
    // Missing alts still get a row (marked in the sheet), since writing them is part of the job.
    if (this.rows.length >= MAX_ROWS) return
    this.rows.push({ section: this.section(), element: 'Image alt', text: alt, link: src })
  }

  private input(attr: (name: string) => string | null): void {
    const type = (attr('type') ?? 'text').toLowerCase()
    if (type === 'hidden') return
    if (type === 'submit' || type === 'button') this.push('Button', attr('value') ?? '')
    else {
      const placeholder = attr('placeholder')
      if (placeholder) this.push('Placeholder', placeholder)
    }
  }
}
