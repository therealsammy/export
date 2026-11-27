/**
 * Turns a stream of open/close/text events into Markdown.
 * It is fed by HTMLRewriter, which reports tags in order but builds no tree,
 * so implicit closes (a new <p> ending the last one) are handled here.
 */

type Kind = 'p' | 'h' | 'li' | 'pre' | 'cell' | 'plain'

interface Inline { tag: string; start: number; href?: string }
interface List { ordered: boolean; n: number }
interface Table { rows: string[][]; headerRow: boolean; row: string[] | null; rowIsHeader: boolean }
interface Block { text: string; group: number }

export interface ImageRef { src: string; alt: string }

const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
const TEXT_BLOCKS = new Set(['p', 'li', 'blockquote', 'pre', 'dt', 'dd', 'figcaption', 'td', 'th', 'caption', 'summary', ...HEADINGS])
const BREAKING = new Set([
  'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'nav', 'figure', 'ul', 'ol', 'dl', 'table',
  'thead', 'tbody', 'tfoot', 'tr', 'form', 'fieldset', 'details', 'address', 'hgroup', 'body', 'center',
])
const PARAGRAPH_CLOSERS = new Set([...BREAKING, ...TEXT_BLOCKS, 'hr'])
const BR = ' '

function escapeStart(text: string): string {
  return /^(#{1,6}\s|>|[-+*]\s|\d+[.)]\s)/.test(text) ? `\\${text}` : text
}

function collapse(text: string): string {
  return text.replace(/[ \t\n\r\f\v ]+/g, ' ').replace(new RegExp(` ?${BR} ?`, 'g'), BR).trim()
}

export class MarkdownBuilder {
  private blocks: Block[] = []
  private buffer = ''
  private stack: string[] = []
  private inlines: Inline[] = []
  private lists: List[] = []
  private tables: Table[] = []
  private quoteDepth = 0
  private listGroup = 0
  readonly images: ImageRef[] = []

  constructor(private readonly base: URL, private readonly withImages = true) {}

  open(tag: string, attr: (name: string) => string | null): void {
    if (tag === 'br') {
      this.buffer += BR
      return
    }
    if (tag === 'img') return this.image(attr)
    if (tag === 'hr') {
      this.flush()
      this.push('---')
      return
    }
    if (PARAGRAPH_CLOSERS.has(tag) && this.top() === 'p') this.popTo('p')
    if (tag === 'li') {
      if (this.top() === 'li') this.popTo('li')
      this.flush()
      const list = this.lists.at(-1)
      if (list) list.n += 1
      this.stack.push('li')
      return
    }
    if (tag === 'td' || tag === 'th') {
      const t = this.tables.at(-1)
      if (t && (this.top() === 'td' || this.top() === 'th')) this.popTo(this.top()!)
      this.flush()
      if (t) {
        if (!t.row) this.startRow(t)
        if (tag === 'td') t.rowIsHeader = false
      }
      this.stack.push(tag)
      return
    }
    if (TEXT_BLOCKS.has(tag) || BREAKING.has(tag)) {
      this.flush()
      if (tag === 'ul' || tag === 'ol') {
        if (this.lists.length === 0) this.listGroup += 1
        this.lists.push({ ordered: tag === 'ol', n: 0 })
      } else if (tag === 'blockquote') this.quoteDepth += 1
      else if (tag === 'table') this.tables.push({ rows: [], headerRow: false, row: null, rowIsHeader: true })
      else if (tag === 'tr') {
        const t = this.tables.at(-1)
        if (t) this.startRow(t)
      }
      this.stack.push(tag)
      return
    }
    if (tag === 'a') {
      const href = this.link(attr('href'))
      this.inlines.push({ tag, start: this.buffer.length, ...(href ? { href } : {}) })
    } else if (tag === 'strong' || tag === 'b' || tag === 'em' || tag === 'i' || (tag === 'code' && !this.inPre())) {
      this.inlines.push({ tag, start: this.buffer.length })
    }
  }

  close(tag: string): void {
    if (TEXT_BLOCKS.has(tag) || BREAKING.has(tag)) {
      if (this.stack.includes(tag)) this.popTo(tag)
      return
    }
    const idx = this.inlines.map((i) => i.tag).lastIndexOf(tag)
    if (idx === -1) return
    const [inline] = this.inlines.splice(idx, 1)
    this.wrapInline(inline!)
  }

  text(chunk: string): void {
    this.buffer += chunk
  }

  finish(): string {
    while (this.stack.length) this.popTo(this.stack.at(-1)!)
    this.flush()
    let out = ''
    this.blocks.forEach((b, i) => {
      if (i > 0) out += b.group > 0 && this.blocks[i - 1]!.group === b.group ? '\n' : '\n\n'
      out += b.text
    })
    return out.replace(/\n{3,}/g, '\n\n').trim() + '\n'
  }

  private top(): string | undefined {
    return this.stack.at(-1)
  }

  private inPre(): boolean {
    return this.stack.includes('pre')
  }

  private popTo(tag: string): void {
    this.flush()
    while (this.stack.length) {
      const t = this.stack.pop()!
      if (t === 'ul' || t === 'ol') this.lists.pop()
      else if (t === 'blockquote') this.quoteDepth = Math.max(0, this.quoteDepth - 1)
      else if (t === 'tr') this.endRow()
      else if (t === 'table') this.endTable()
      if (t === tag) break
    }
  }

  private link(href: string | null): string | null {
    if (!href) return null
    const h = href.trim()
    if (h.startsWith('#') || /^(javascript|data|vbscript):/i.test(h)) return null
    try {
      return new URL(h, this.base).toString()
    } catch {
      return null
    }
  }

  private image(attr: (name: string) => string | null): void {
    const raw = attr('src') ?? attr('data-src') ?? attr('data-lazy-src') ?? attr('srcset')?.split(/\s+/)[0] ?? null
    if (!raw || raw.startsWith('data:')) return
    if (attr('width') === '1' || attr('height') === '1') return
    let src: string
    try {
      src = new URL(raw, this.base).toString()
    } catch {
      return
    }
    const alt = collapse(attr('alt') ?? '')
    this.images.push({ src, alt })
    if (this.withImages) this.buffer += ` ![${alt.replace(/[[\]]/g, '')}](${src.replace(/ /g, '%20')}) `
  }

  private wrapInline(inline: Inline): void {
    const start = Math.min(inline.start, this.buffer.length)
    const inner = this.buffer.slice(start)
    const lead = /^\s*/.exec(inner)![0]
    const trail = /\s*$/.exec(inner)![0]
    const core = inner.trim()
    if (!core) return
    let wrapped = core
    if (inline.tag === 'a') wrapped = inline.href ? `[${core.replace(/[[\]]/g, '')}](${inline.href})` : core
    else if (inline.tag === 'strong' || inline.tag === 'b') wrapped = `**${core}**`
    else if (inline.tag === 'em' || inline.tag === 'i') wrapped = `_${core}_`
    else if (inline.tag === 'code') wrapped = `\`${core.replace(/`/g, "'")}\``
    this.buffer = this.buffer.slice(0, start) + lead + wrapped + trail
  }

  private kind(): Kind {
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const t = this.stack[i]!
      if (t === 'pre') return 'pre'
      if (HEADINGS.has(t)) return 'h'
      if (t === 'td' || t === 'th') return 'cell'
      if (t === 'li') return 'li'
    }
    return this.stack.some((t) => t === 'p') ? 'p' : 'plain'
  }

  private listIndent(): string {
    return this.lists.slice(0, -1).map((l) => (l.ordered ? '   ' : '  ')).join('')
  }

  private flush(): void {
    const raw = this.buffer
    this.buffer = ''
    for (const i of this.inlines) i.start = 0
    const kind = this.kind()
    if (kind === 'pre') {
      const code = raw.replace(new RegExp(BR, 'g'), '\n').replace(/^\n+|\s+$/g, '')
      if (code) this.push('```\n' + code + '\n```')
      return
    }
    const text = collapse(raw)
    if (!text) return
    if (kind === 'cell') {
      const row = this.tables.at(-1)?.row
      if (row) {
        row.push(text.replace(/\|/g, '\\|').replace(new RegExp(BR, 'g'), ' '))
        return
      }
    }
    if (kind === 'h') {
      const level = Number([...this.stack].reverse().find((t) => HEADINGS.has(t))!.slice(1))
      this.push(`${'#'.repeat(level)} ${text.replace(new RegExp(BR, 'g'), ' ')}`)
      return
    }
    if (kind === 'li') {
      const list = this.lists.at(-1)
      const marker = list?.ordered ? `${list.n}. ` : '- '
      const indent = this.listIndent()
      const pad = indent + ' '.repeat(marker.length)
      this.push(indent + marker + text.replace(new RegExp(BR, 'g'), `  \n${pad}`), this.listGroup)
      return
    }
    this.push(escapeStart(text).replace(new RegExp(BR, 'g'), '  \n'))
  }

  private push(text: string, group = 0): void {
    const quoted = this.quoteDepth > 0 ? text.split('\n').map((l) => `${'> '.repeat(this.quoteDepth)}${l}`).join('\n') : text
    this.blocks.push({ text: quoted, group })
  }

  private startRow(t: Table): void {
    this.endRow()
    t.row = []
    t.rowIsHeader = true
  }

  private endRow(): void {
    const t = this.tables.at(-1)
    if (!t?.row) return
    if (t.row.length) {
      if (t.rows.length === 0) t.headerRow = t.rowIsHeader
      t.rows.push(t.row)
    }
    t.row = null
  }

  private endTable(): void {
    this.endRow()
    const t = this.tables.pop()
    if (!t || t.rows.length === 0) return
    const width = Math.max(...t.rows.map((r) => r.length))
    if (width === 1) {
      for (const r of t.rows) this.push(r[0]!)
      return
    }
    const pad = (r: string[]) => `| ${[...r, ...Array(width - r.length).fill('')].join(' | ')} |`
    const rows = t.headerRow ? t.rows : [Array(width).fill(''), ...t.rows]
    const lines = [pad(rows[0]!), `|${' --- |'.repeat(width)}`, ...rows.slice(1).map(pad)]
    this.push(lines.join('\n'))
  }
}
